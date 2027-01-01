//! Protocol v1 uses a single request per Unix stream. A watch request keeps
//! its stream open. Every successful frame contains an existing CLI value.
use crate::{Command, observer::Worker};
use anyhow::{Context, Result, bail, ensure};
use hubble_sync::store::{Folder, SCHEMA_VERSION, Store};
use rustix::event::{PollFd, PollFlags, Timespec, poll};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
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

struct Observer {
    worker: Arc<Worker>,
    persistent: bool,
}

pub struct Service {
    state: PathBuf,
    interval: u64,
    workers: Mutex<HashMap<String, Observer>>,
}

impl Service {
    pub fn new(state: PathBuf, interval: u64) -> Self {
        Self {
            state,
            interval,
            workers: Mutex::default(),
        }
    }
    // Each in-flight scan or watch holds one reference. Acquire and retire
    // under the same lock so a simultaneous subscriber cannot lose its worker.
    fn with_worker<T>(
        &self,
        db: &Store,
        id: &str,
        run: impl FnOnce(&Worker) -> Result<T>,
    ) -> Result<T> {
        let worker = {
            let mut workers = self.workers.lock().unwrap();
            let folder = db.lookup(id)?;
            let persistent = folder.persistent;
            if let Some(slot) = workers.get_mut(id) {
                slot.persistent |= persistent;
                slot.worker.clone()
            } else {
                let worker = Arc::new(Worker::spawn(&self.state, folder, self.interval)?);
                workers.insert(
                    id.to_owned(),
                    Observer {
                        worker: worker.clone(),
                        persistent,
                    },
                );
                worker
            }
        };
        let result = run(&worker);
        let mut workers = self.workers.lock().unwrap();
        drop(worker);
        if workers
            .get(id)
            .is_some_and(|slot| !slot.persistent && Arc::strong_count(&slot.worker) == 1)
        {
            workers.remove(id);
        }
        result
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
                json!(self.with_worker(&db, &folder.id, |w| w.scan(false))?)
            }
            Command::OpenTemporary { path } => {
                ensure!(path.is_absolute(), "absolute path required");
                json!(db.open_folder(&path, false)?)
            }
            Command::List => json!(db.list()?),
            Command::Snapshot { folder } => db.snapshot(&db.lookup(&folder)?.id)?,
            Command::Events { folder, after } => db.events(&db.lookup(&folder)?.id, after)?,
            Command::Scan { ref folder } | Command::Resume { ref folder } => {
                let f = db.lookup(folder)?;
                json!(self.with_worker(&db, &f.id, |w| {
                    w.scan(matches!(command, Command::Resume { .. }))
                })?)
            }
            Command::Forget { folder } => {
                let f = db.lookup(&folder)?;
                let mut workers = self.workers.lock().unwrap();
                db.forget(&f.id)?;
                workers.remove(&f.id);
                json!({"forgotten":f.id})
            }
            Command::Watch {
                folder,
                after,
                snapshot,
                ..
            } => {
                let f = db.lookup(&folder)?;
                return self.subscribe(&db, f, after, false, snapshot, |message| match message {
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
        snapshot: bool,
        mut emit: impl FnMut(Option<Value>) -> Result<()>,
    ) -> Result<()> {
        let mut cursor = after.unwrap_or(f.sequence);
        ensure!((0..=f.sequence).contains(&cursor), "invalid sequence");
        let mut status = String::new();
        // Subscribe before reading the watermark. A concurrent commit is
        // either visible to this query or will cause a later wake-up.
        self.with_worker(db, &f.id, |worker| {
            let changed = worker.subscribe();
            // Changes while the cache was idle must be visible before the first
            // snapshot or replay. A failed scan retains the last good index.
            if initial_scan || !f.persistent {
                // A cold scan can exceed the SDK's idle timeout. Keep the
                // subscription alive without publishing a partial snapshot.
                let reply = worker.request_scan(false)?;
                loop {
                    match reply.recv_timeout(Duration::from_secs(5)) {
                        Ok(_) => break,
                        Err(RecvTimeoutError::Timeout) => emit(None)?,
                        Err(RecvTimeoutError::Disconnected) => bail!("observer stopped"),
                    }
                }
            }
            if snapshot {
                let mut value = db.snapshot(&f.id)?;
                cursor = value["folder"]["sequence"]
                    .as_i64()
                    .context("missing sequence")?;
                value["type"] = json!("snapshot");
                emit(Some(value))?;
            }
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
                match changed.recv_timeout(Duration::from_secs(if f.persistent { 5 } else { 1 })) {
                    Ok(()) | Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => bail!("Folder no longer observed"),
                }
            }
        })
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
    let seconds = std::env::var("HUBBLE_SYNC_IDLE_TIMEOUT_SECS")
        .unwrap_or_else(|_| "0".into())
        .parse::<u32>()
        .context("expected an idle timeout in seconds")?;
    ensure!(seconds <= 86400, "idle timeout cannot exceed one day");
    let mut timeout = (seconds > 0).then_some(Timespec {
        tv_sec: seconds.into(),
        tv_nsec: 0,
    });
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
    for folder in db.list()?.into_iter().filter(|f| f.persistent) {
        service.with_worker(&db, &folder.id, |worker| {
            worker.wake();
            Ok(())
        })?;
    }
    let listener = UnixListener::bind(&socket)?;
    listener.set_nonblocking(true)?;
    fs::set_permissions(&socket, Permissions::from_mode(0o600))?;
    eprintln!("Hubble Sync listening on {}", socket.display());
    // A completed request can release the last temporary observer. Wake the
    // accept loop then, rather than polling for idle workers in the background.
    let (mut completed, wake) = UnixStream::pair()?;
    let wake = Arc::new(wake);
    // Only app-managed launches inherit a lifetime pipe. EOF shortens the
    // idle grace period without interrupting shared or persistent observers.
    const OWNER_GONE: u8 = 2;
    if std::env::var("HUBBLE_SYNC_OWNER_PIPE").as_deref() == Ok("1") {
        let wake = wake.clone();
        std::thread::spawn(move || {
            let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
            let _ = (&*wake).write_all(&[OWNER_GONE]);
        });
    }
    loop {
        let idle = Arc::strong_count(&service) == 1 && service.workers.lock().unwrap().is_empty();
        let mut fds = [
            PollFd::new(&listener, PollFlags::IN),
            PollFd::new(&completed, PollFlags::IN),
        ];
        let expired = match poll(&mut fds, if idle { timeout.as_ref() } else { None }) {
            Err(rustix::io::Errno::INTR) => continue,
            Err(e) => return Err(e.into()),
            Ok(count) => count == 0,
        };
        let incoming = fds[0].revents().contains(PollFlags::IN);
        if fds[1].revents().contains(PollFlags::IN) {
            let mut reason = [0];
            completed.read_exact(&mut reason)?;
            if reason[0] == OWNER_GONE {
                timeout = Some(Timespec {
                    tv_sec: 0,
                    tv_nsec: 0,
                });
            }
        }
        if !incoming && !expired {
            continue;
        }
        let mut stream = match listener.accept() {
            Ok((s, _)) => {
                s.set_nonblocking(false)?;
                s
            }
            // Give a connection queued at the deadline priority over shutdown.
            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                if expired {
                    fs::remove_file(&socket)?;
                    return Ok(());
                }
                continue;
            }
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
        let wake = wake.clone();
        std::thread::spawn(move || {
            if let Err(error) = handle(&service, &mut stream) {
                let _ = writeln!(
                    stream,
                    "{}",
                    json!({"version":VERSION,"error":error.to_string()})
                );
            }
            drop(stream);
            drop(service);
            let _ = (&*wake).write_all(&[1]);
        });
    }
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
