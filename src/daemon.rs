//! Protocol v1 uses a single request per Unix stream. A watch request keeps
//! its stream open. Every successful frame contains an existing CLI value.
use crate::{Command, observer::Worker};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use simple_sync::store::{Folder, SCHEMA_VERSION, Store};
use std::{
    collections::HashMap,
    fs::{self, File, Permissions},
    io::{BufRead, BufReader, ErrorKind, Read, Write},
    os::unix::{
        fs::{FileTypeExt, MetadataExt, PermissionsExt},
        net::{UnixListener, UnixStream},
    },
    path::{Path, PathBuf},
    sync::{Arc, Mutex, mpsc::RecvTimeoutError},
    time::Duration,
};

const SOCKET: &str = "ss.sock";
const VERSION: u8 = 1;
const RELEASE: &str = env!("CARGO_PKG_VERSION");

#[derive(Serialize, Deserialize)]
struct Request {
    version: u8,
    command: Command,
}

pub struct Service {
    state: PathBuf,
    interval: u64,
    workers: Mutex<HashMap<String, Arc<Worker>>>,
}

impl Service {
    pub fn new(state: PathBuf, interval: u64) -> Self {
        Self {
            state,
            interval,
            workers: Mutex::default(),
        }
    }
    fn ensure_worker(&self, db: &Store, id: &str) -> Result<Arc<Worker>> {
        let mut workers = self.workers.lock().unwrap();
        if let Some(w) = workers.get(id) {
            return Ok(w.clone());
        }
        let w = Arc::new(Worker::spawn(&self.state, db.lookup(id)?, self.interval)?);
        workers.insert(id.to_owned(), w.clone());
        Ok(w)
    }

    fn request(&self, command: Command, stream: &mut UnixStream) -> Result<()> {
        let db = Store::open(&self.state)?;
        let reply = match command {
            Command::Daemon { .. } => bail!("daemon already running"),
            Command::DaemonStatus => {
                json!({"pid":std::process::id(),"version":VERSION,"release":RELEASE,"schema":SCHEMA_VERSION,"observers":self.workers.lock().unwrap().len()})
            }
            Command::Add { path } => {
                ensure!(path.is_absolute(), "absolute path required");
                let folder = db.register(&path)?;
                let w = self.ensure_worker(&db, &folder.id)?;
                json!(w.scan(false)?)
            }
            Command::List => json!(db.list()?),
            Command::Snapshot { folder } => db.snapshot(&db.lookup(&folder)?.id)?,
            Command::Events { folder, after } => db.events(&db.lookup(&folder)?.id, after)?,
            Command::Scan { ref folder } | Command::Resume { ref folder } => {
                let f = db.lookup(folder)?;
                json!(
                    self.ensure_worker(&db, &f.id)?
                        .scan(matches!(command, Command::Resume { .. }))?
                )
            }
            Command::Forget { folder } => {
                let f = db.lookup(&folder)?;
                let mut workers = self.workers.lock().unwrap();
                db.forget(&f.id)?;
                workers.remove(&f.id);
                json!({"forgotten":f.id})
            }
            Command::Watch { folder, after, .. } => {
                let f = db.lookup(&folder)?;
                return self.subscribe(&db, f, after, false, |message| match message {
                    Some(value) => send(stream, &value),
                    None => Ok(stream.write_all(b"\n")?),
                });
            }
        };
        send(stream, &reply)
    }

    pub fn subscribe(
        &self,
        db: &Store,
        f: Folder,
        after: Option<i64>,
        initial_scan: bool,
        mut emit: impl FnMut(Option<Value>) -> Result<()>,
    ) -> Result<()> {
        let mut cursor = after.unwrap_or(f.sequence);
        ensure!((0..=f.sequence).contains(&cursor), "invalid sequence");
        let mut status = String::new();
        // Subscribe before reading the watermark. A concurrent commit is
        // either visible to this query or will cause a later wake-up.
        let worker = self.ensure_worker(db, &f.id)?;
        let changed = worker.subscribe();
        if initial_scan {
            let _ = worker.scan(false);
        }
        drop(worker);
        loop {
            let current = db.lookup(&f.id)?;
            let idle = status == current.status && current.sequence == cursor;
            if status != current.status {
                emit(Some(json!({"type":"status","folder":current})))?;
                status = current.status;
            }
            if current.sequence > cursor {
                let message = db.events(&f.id, cursor)?;
                let reset = message["type"] == "resyncRequired";
                cursor = message["folder"]["sequence"]
                    .as_i64()
                    .context("missing sequence")?;
                emit(Some(message))?;
                if reset {
                    return Ok(());
                }
            }
            // Send a heartbeat even when no-op scans wake the subscriber
            // more often than this timeout. Disconnected readers are reaped.
            if idle {
                emit(None)?;
            }
            match changed.recv_timeout(Duration::from_secs(5)) {
                Ok(()) | Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => bail!("Folder no longer observed"),
            }
        }
    }
}

fn send(stream: &mut UnixStream, value: &Value) -> Result<()> {
    #[derive(Serialize)]
    struct Response<'a> {
        version: u8,
        release: &'static str,
        schema: i64,
        result: &'a Value,
    }
    let mut frame = serde_json::to_vec(&Response {
        version: VERSION,
        release: RELEASE,
        schema: SCHEMA_VERSION,
        result: value,
    })?;
    frame.push(b'\n');
    Ok(stream.write_all(&frame)?)
}

fn handle(service: &Service, stream: &mut UnixStream) -> Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(15)))?;
    let mut frame = Vec::new();
    BufReader::new(stream.take(65536)).read_until(b'\n', &mut frame)?;
    ensure!(frame.ends_with(b"\n"), "invalid or oversized frame");
    let request: Request = serde_json::from_slice(&frame)?;
    ensure!(request.version == VERSION, "unsupported protocol version");
    service.request(request.command, stream)
}

fn private(state: &Path) -> Result<()> {
    let m = fs::metadata(state)?;
    ensure!(
        m.uid() == rustix::process::geteuid().as_raw() && m.mode() & 0o077 == 0,
        "daemon requires a private state directory owned by the current user (mode 0700)"
    );
    Ok(())
}

pub fn run(state: PathBuf, interval: u64) -> Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new()
        .mode(0o700)
        .recursive(true)
        .create(&state)?;
    private(&state)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(state.join("daemon.lock"))?;
    lock.try_lock()
        .context("another daemon owns this state directory")?;
    let socket = state.join(SOCKET);
    if let Ok(meta) = socket.symlink_metadata() {
        ensure!(
            meta.file_type().is_socket(),
            "refusing to replace a non-socket"
        );
        fs::remove_file(&socket)?;
    }
    let db = Store::open(&state)?;
    let service = Arc::new(Service::new(state, interval));
    for folder in db.list()? {
        let worker = service.ensure_worker(&db, &folder.id)?;
        worker.wake();
    }
    let listener = UnixListener::bind(&socket)?;
    fs::set_permissions(&socket, Permissions::from_mode(0o600))?;
    eprintln!("Simple Sync listening on {}", socket.display());
    for conn in listener.incoming() {
        let mut stream = match conn {
            Ok(s) => s,
            Err(e) => {
                eprintln!("Accept failed: {e}");
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
        };
        if Arc::strong_count(&service) > 128 {
            continue;
        }
        let service = service.clone();
        std::thread::spawn(move || {
            if let Err(error) = handle(&service, &mut stream) {
                let _ = writeln!(
                    stream,
                    "{}",
                    json!({"version":VERSION,"error":error.to_string()})
                );
            }
        });
    }
    Ok(())
}

/// Do not retry a mutation locally after a lost response.
pub fn forward(state: &Path, command: &Command) -> Result<bool> {
    let path = state.join(SOCKET);
    if !path.exists() {
        return Ok(false);
    }
    private(state)?;
    let mut stream = match UnixStream::connect(path) {
        Ok(s) => s,
        Err(e) if matches!(e.kind(), ErrorKind::ConnectionRefused | ErrorKind::NotFound) => {
            return Ok(false);
        }
        Err(e) => return Err(e.into()),
    };
    writeln!(stream, "{}", json!({"version":VERSION,"command":command}))?;
    let mut received = false;
    let mut finished = false;
    for line in BufReader::new(stream).lines() {
        let line = line?;
        if line.is_empty() {
            continue;
        }
        let msg: Value = serde_json::from_str(&line)?;
        ensure!(msg["version"] == VERSION, "unsupported daemon");
        if let Some(error) = msg["error"].as_str() {
            bail!("{error}")
        }
        finished = msg["result"]["type"] == "resyncRequired";
        crate::print_json(&msg["result"])?;
        received = true;
    }
    ensure!(received, "daemon disconnected without replying");
    ensure!(
        !matches!(command, Command::Watch { .. }) || finished,
        "daemon disconnected during watch"
    );
    Ok(true)
}
