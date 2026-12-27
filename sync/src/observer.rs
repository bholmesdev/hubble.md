//! Each Folder owns one worker. Native events and explicit scans share its
//! queue. Subscribers receive only a wake-up; SQLite holds the actual data.
use anyhow::{Context, Result, anyhow};
use hubble_sync::{
    scan,
    store::{Folder, Store},
};
use notify::{Config, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    path::Path,
    sync::{
        Arc, Mutex,
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError},
    },
    time::{Duration, Instant},
};

enum Work {
    Hint,
    Scan {
        resume: bool,
        reply: SyncSender<Result<Folder>>,
    },
    Stop,
}

#[derive(Clone, Default)]
struct Listeners(Arc<Mutex<Vec<SyncSender<()>>>>);
impl Listeners {
    fn wake(&self) {
        self.0
            .lock()
            .unwrap()
            .retain(|tx| !matches!(tx.try_send(()), Err(TrySendError::Disconnected(_))));
    }
}

pub struct Worker {
    thread: Option<std::thread::JoinHandle<()>>,
    queue: SyncSender<Work>,
    listeners: Listeners,
}

impl Worker {
    pub fn spawn(state: &Path, folder: Folder, seconds: u64) -> Result<Self> {
        let mut store = Store::open(state)?;
        let (queue, rx) = mpsc::sync_channel(64);
        let listeners = Listeners::default();
        let notify = listeners.clone();
        let sender = queue.clone();
        let thread = std::thread::Builder::new()
            .name(format!("folder-{}", folder.id))
            .spawn(move || {
                let mut watcher = None;
                let mut status = folder.status.clone();
                loop {
                    if watcher.is_none()
                        && status != "mismatch"
                        && scan::root_key(&folder.path).is_ok_and(|k| folder.matches_root(&k))
                    {
                        match attach(&folder.path, sender.clone()) {
                            Ok(w) => watcher = Some(w),
                            Err(e) => eprintln!("Watcher unavailable; polling instead: {e}"),
                        }
                    }
                    let next = match rx.recv_timeout(Duration::from_secs(seconds)) {
                        Ok(Work::Hint) => debounce(&rx),
                        Ok(work) => work,
                        Err(RecvTimeoutError::Timeout) => Work::Hint,
                        Err(RecvTimeoutError::Disconnected) => break,
                    };
                    if matches!(next, Work::Stop) {
                        break;
                    }
                    let result =
                        store.refresh(&folder.id, matches!(next, Work::Scan { resume: true, .. }));
                    match &result {
                        Ok(f) => status = f.status.clone(),
                        Err(e) => {
                            eprintln!("Scan interrupted: {e:#}");
                            if let Ok(f) = store.lookup(&folder.id) {
                                status = f.status;
                            }
                        }
                    }
                    if matches!(status.as_str(), "mismatch" | "unavailable") {
                        watcher = None;
                    }
                    notify.wake();
                    if let Work::Scan { reply, .. } = next {
                        let _ = reply.send(result);
                    }
                }
                notify.wake();
            })?;
        Ok(Self {
            queue,
            listeners,
            thread: Some(thread),
        })
    }

    pub fn wake(&self) {
        let _ = self.queue.try_send(Work::Hint);
    }

    pub fn scan(&self, resume: bool) -> Result<Folder> {
        let (reply, rx) = mpsc::sync_channel(1);
        self.queue
            .send(Work::Scan { resume, reply })
            .map_err(|_| anyhow!("observer stopped"))?;
        rx.recv().context("observer stopped")?
    }

    pub fn subscribe(&self) -> Receiver<()> {
        let (tx, rx) = mpsc::sync_channel(1);
        self.listeners.0.lock().unwrap().push(tx);
        rx
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.queue.send(Work::Stop);
        // Do not let a replacement worker race the previous worker's last scan.
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn debounce(rx: &Receiver<Work>) -> Work {
    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline {
        match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(Work::Hint) => continue,
            Ok(other) => return other,
            Err(_) => break,
        }
    }
    Work::Hint
}

fn attach(root: &Path, tx: SyncSender<Work>) -> notify::Result<RecommendedWatcher> {
    let mut watcher = RecommendedWatcher::new(
        move |event: notify::Result<notify::Event>| {
            if !event.is_ok_and(|e| e.kind.is_access()) {
                let _ = tx.try_send(Work::Hint);
            }
        },
        Config::default().with_follow_symlinks(false),
    )?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    Ok(watcher)
}
