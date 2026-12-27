use anyhow::{Context, Result, ensure};
use clap::{Parser, Subcommand};
use notify::{Config, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use serde_json::json;
use simple_sync::{
    scan,
    store::{Folder, Store},
};
use std::{
    io::{self, Write},
    path::PathBuf,
    sync::mpsc::{RecvTimeoutError, sync_channel},
    time::{Duration, Instant},
};

#[derive(Parser)]
#[command(
    version,
    about = "Observe local Folders and replay changes as JSON. No remote sync."
)]
struct Cli {
    /// Directory for the private SQLite index, outside observed Folders
    #[arg(long, global = true)]
    state: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Register an existing directory and scan it
    Add { path: PathBuf },
    /// Show registered Folders and last observed status
    List,
    /// Reconcile once. FOLDER accepts a registered path or ID
    Scan { folder: String },
    /// Print the last committed node tree without scanning
    Snapshot { folder: String },
    /// Replay committed batches after a snapshot sequence
    Events {
        folder: String,
        #[arg(long, default_value_t = 0)]
        after: i64,
    },
    /// Observe a Folder continuously, printing JSON lines
    Watch {
        folder: String,
        /// Replay changes after this sequence before following
        #[arg(long)]
        after: Option<i64>,
        /// Periodic full scan interval in seconds
        #[arg(long,default_value_t=60,value_parser=clap::value_parser!(u64).range(1..=86400))]
        interval: u64,
    },
    /// Clear a mismatch pause after restoring the original root
    Resume { folder: String },
    /// Drop the registration, index and event history. Leaves files intact
    Forget { folder: String },
}

fn print_json(value: impl Serialize) -> Result<()> {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &value)?;
    out.write_all(b"\n")?;
    out.flush()?;
    Ok(())
}

fn watch(
    mut store: Store,
    state: PathBuf,
    f: Folder,
    after: Option<i64>,
    interval: u64,
) -> Result<()> {
    let mut cursor = after.unwrap_or(f.sequence);
    ensure!((0..=f.sequence).contains(&cursor), "invalid sequence");
    // Keep stdout backpressure out of the observer. The durable cursor
    // covers any number of coalesced wakeups, including a blocked writer.
    let reader = Store::open(&state)?;
    let (pulse, changed) = sync_channel(1);
    let id = f.id.clone();
    let worker = std::thread::spawn(move || observe_loop(&mut store, f, interval, pulse));
    let mut status = String::new();
    while changed.recv().is_ok() {
        let current = reader.lookup(&id)?;
        if status != current.status {
            print_json(json!({"type":"status","folder":current}))?;
            status = current.status.clone();
        }
        if current.sequence > cursor {
            let msg = reader.events(&id, cursor)?;
            print_json(&msg)?;
            if msg["type"] == "resyncRequired" {
                return Ok(());
            }
            cursor = msg["folder"]["sequence"]
                .as_i64()
                .context("missing sequence")?;
        }
    }
    worker
        .join()
        .map_err(|_| anyhow::anyhow!("observer stopped"))?
}

fn observe_loop(
    store: &mut Store,
    f: Folder,
    interval: u64,
    pulse: std::sync::mpsc::SyncSender<()>,
) -> Result<()> {
    let (tx, rx) = sync_channel(1);
    let mut watcher = None;
    let mut status = f.status.clone();
    loop {
        // Watcher hints are bounded and coalesced. A hint during scanning
        // waits in the channel for the next pass, including the initial one.
        if watcher.is_none()
            && status != "mismatch"
            && scan::root_key(&f.path).is_ok_and(|key| f.matches_root(&key))
        {
            let sender = tx.clone();
            let attach = || -> notify::Result<_> {
                let mut w = RecommendedWatcher::new(
                    move |event: notify::Result<notify::Event>| {
                        if event.is_ok_and(|e| e.kind.is_access()) {
                            return;
                        }
                        let _ = sender.try_send(());
                    },
                    Config::default().with_follow_symlinks(false),
                )?;
                w.watch(&f.path, RecursiveMode::Recursive)?;
                Ok(w)
            };
            match attach() {
                Ok(w) => watcher = Some(w),
                Err(e) => eprintln!("Watcher unavailable; polling instead: {e}"),
            }
        }
        let current = match store.refresh(&f.id, false) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("Scan interrupted: {e:#}");
                store.lookup(&f.id)?
            }
        };
        if current.status == "mismatch" || current.status == "unavailable" {
            watcher = None;
        }
        status = current.status;
        let _ = pulse.try_send(());
        if rx.recv_timeout(Duration::from_secs(interval)).is_ok() {
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if matches!(
                    rx.recv_timeout(Duration::from_millis(250)),
                    Err(RecvTimeoutError::Timeout)
                ) {
                    break;
                }
            }
        }
    }
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    let state = cli
        .state
        .or_else(|| std::env::var_os("SIMPLE_SYNC_STATE").map(PathBuf::from))
        .or_else(|| std::env::var_os("HOME").map(|p| PathBuf::from(p).join(".simple-sync")))
        .context("set --state to a directory outside the Folder")?;
    if let Command::Add { path } = &cli.command {
        let p = path.canonicalize()?;
        let state_abs = std::path::absolute(&state)?;
        let existing = state_abs
            .ancestors()
            .find(|a| a.exists())
            .context("missing index parent")?;
        let suffix = state_abs.strip_prefix(existing)?;
        ensure!(
            !suffix
                .components()
                .any(|c| c == std::path::Component::ParentDir),
            "invalid index path"
        );
        let target = existing.canonicalize()?.join(suffix);
        ensure!(!target.starts_with(&p), "choose --state outside the Folder");
    }
    let mut store = Store::open(&state)?;
    match cli.command {
        Command::List => print_json(store.list()?),
        Command::Add { path } => {
            let f = store.register(&path)?;
            print_json(store.refresh(&f.id, false)?)
        }
        Command::Snapshot { folder } => print_json(store.snapshot(&store.lookup(&folder)?.id)?),
        Command::Events { folder, after } => {
            print_json(store.events(&store.lookup(&folder)?.id, after)?)
        }
        Command::Scan { folder } => print_json(store.refresh(&store.lookup(&folder)?.id, false)?),
        Command::Resume { folder } => print_json(store.refresh(&store.lookup(&folder)?.id, true)?),
        Command::Watch {
            folder,
            after,
            interval,
        } => {
            let f = store.lookup(&folder)?;
            watch(store, state, f, after, interval)
        }
        Command::Forget { folder } => {
            let f = store.lookup(&folder)?;
            store.forget(&f.id)?;
            print_json(json!({"forgotten":f.id}))
        }
    }
}
