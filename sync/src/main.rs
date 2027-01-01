#[cfg(unix)]
mod daemon;
#[cfg(unix)]
mod observer;
#[cfg(unix)]
use anyhow::{Context, Result, ensure};
use clap::{Parser, Subcommand};
#[cfg(unix)]
use hubble_sync::store::Store;
use serde::{Deserialize, Serialize};
#[cfg(unix)]
use serde_json::json;
#[cfg(unix)]
use std::io::{self, Write};
use std::path::PathBuf;

#[derive(Parser)]
#[command(
    name = "hubble",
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

#[derive(Subcommand, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Command {
    /// Run the shared Hubble Sync daemon
    Daemon {
        #[arg(long,default_value_t=60,value_parser=clap::value_parser!(u64).range(1..=86400))]
        interval: u64,
    },
    /// Show protocol version, process ID and active observer count
    DaemonStatus,
    /// Register an existing directory and scan it
    Add { path: PathBuf },
    // A distinct IPC operation keeps older daemons from persisting temporary opens.
    #[command(skip)]
    OpenTemporary { path: PathBuf },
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
        #[arg(skip)]
        #[serde(default)]
        snapshot: bool,
        /// Standalone scan interval in seconds. A running daemon uses its own interval
        #[arg(long,default_value_t=60,value_parser=clap::value_parser!(u64).range(1..=86400))]
        #[serde(default)]
        interval: u64,
    },
    /// Clear a mismatch pause after restoring the original root
    Resume { folder: String },
    /// Drop the registration, index and event history. Leaves files intact
    Forget { folder: String },
}

#[cfg(unix)]
fn print_json(value: impl Serialize) -> Result<()> {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &value)?;
    out.write_all(b"\n")?;
    out.flush()?;
    Ok(())
}

#[cfg(windows)]
fn main() {
    eprintln!("Hubble Sync named-pipe daemon support is not part of this scanner change.");
    std::process::exit(1);
}

#[cfg(unix)]
fn main() -> Result<()> {
    let cli = Cli::parse();
    let state = cli
        .state
        .or_else(|| std::env::var_os("HUBBLE_SYNC_STATE").map(PathBuf::from))
        .or_else(|| std::env::var_os("SIMPLE_SYNC_STATE").map(PathBuf::from))
        .or_else(|| {
            std::env::var_os("HOME").map(|p| {
                let home = PathBuf::from(p);
                let current = home.join(".hubble-sync");
                let legacy = home.join(".simple-sync");
                // Keep the original index and live socket together across the rename.
                if !current.exists() && legacy.exists() {
                    legacy
                } else {
                    current
                }
            })
        })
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
    let mut command = cli.command;
    match &mut command {
        Command::Daemon { interval } => return daemon::run(state, *interval),
        Command::Add { path } => *path = std::path::absolute(&*path)?,
        Command::Scan { folder }
        | Command::Watch { folder, .. }
        | Command::Snapshot { folder }
        | Command::Events { folder, .. }
        | Command::Resume { folder }
        | Command::Forget { folder } => {
            if uuid::Uuid::parse_str(folder).is_err() {
                *folder = std::path::absolute(&*folder)?
                    .to_str()
                    .context("expected UTF-8 path")?
                    .to_string();
            }
        }
        _ => {}
    }
    if daemon::forward(&state, &command)? {
        return Ok(());
    }
    ensure!(
        !matches!(command, Command::DaemonStatus),
        "daemon is not running"
    );
    let mut store = Store::open(&state)?;
    match command {
        Command::Daemon { .. } | Command::DaemonStatus | Command::OpenTemporary { .. } => {
            unreachable!()
        }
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
            snapshot,
        } => {
            let f = store.lookup(&folder)?;
            daemon::Service::new(state, interval).subscribe(
                &store,
                f,
                after,
                true,
                snapshot,
                |msg| match msg {
                    Some(value) => print_json(value),
                    None => Ok(()),
                },
            )
        }
        Command::Forget { folder } => {
            let f = store.lookup(&folder)?;
            store.forget(&f.id)?;
            print_json(json!({"forgotten":f.id}))
        }
    }
}
