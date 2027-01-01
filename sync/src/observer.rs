//! Each Folder owns one worker. Native events and explicit scans share its
//! queue. Subscribers receive only a wake-up; SQLite holds the actual data.
use anyhow::{Context, Result, anyhow};
use hubble_sync::{
    scan,
    store::{Folder, Store},
};
use notify::{
    Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher, event::ModifyKind,
};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError},
    },
    time::{Duration, Instant},
};

// The queue holds wakeups only. A full queue can coalesce a wakeup without
// losing its paths. Uncertain or unbounded batches require a complete scan.
const MAX_EDITS: usize = 64;

#[derive(Default)]
struct Dirty {
    full: bool,
    paths: BTreeSet<PathBuf>,
}

impl Dirty {
    fn record(&mut self, event: notify::Result<Event>) {
        if self.full {
            return;
        }
        // macOS can report both metadata and data for a single truncate/write.
        if let Ok(event) = event
            && !event.need_rescan()
            && matches!(
                event.kind,
                EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Metadata(_))
            )
            && let [path] = event.paths.as_slice()
        {
            self.paths.insert(path.clone());
            if self.paths.len() <= MAX_EDITS {
                return;
            }
        }
        self.full = true;
        self.paths.clear();
    }
}

enum Work {
    Hint,
    Sweep,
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
                let dirty = Arc::new(Mutex::new(Dirty::default()));
                let interval = Duration::from_secs(seconds);
                let mut sweep = Instant::now() + interval;
                let mut watcher = None;
                let mut status = folder.status.clone();
                loop {
                    if watcher.is_none()
                        && status != "mismatch"
                        && scan::root_key(&folder.path).is_ok_and(|k| folder.matches_root(&k))
                    {
                        match attach(&folder.path, sender.clone(), dirty.clone()) {
                            Ok(w) => watcher = Some(w),
                            Err(e) => eprintln!("Watcher unavailable; polling instead: {e}"),
                        }
                    }
                    let next =
                        match rx.recv_timeout(sweep.saturating_duration_since(Instant::now())) {
                            Ok(Work::Hint) => debounce(&rx, sweep),
                            Ok(work) => work,
                            Err(RecvTimeoutError::Timeout) => Work::Sweep,
                            Err(RecvTimeoutError::Disconnected) => break,
                        };
                    if matches!(next, Work::Stop) {
                        break;
                    }
                    // Hints arriving after this point belong to the next batch.
                    // Targeted updates never postpone a periodic repair.
                    let batch = std::mem::take(&mut *dirty.lock().unwrap());
                    let result = if matches!(next, Work::Hint)
                        && !batch.full
                        && Instant::now() < sweep
                    {
                        if batch.paths.is_empty() {
                            continue;
                        }
                        store.refresh_edits(&folder.id, &batch.paths)
                    } else {
                        let result = store
                            .refresh(&folder.id, matches!(next, Work::Scan { resume: true, .. }));
                        sweep = Instant::now() + interval;
                        result
                    };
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
        let _ = self.queue.try_send(Work::Sweep);
    }

    pub fn scan(&self, resume: bool) -> Result<Folder> {
        self.request_scan(resume)?
            .recv()
            .context("observer stopped")?
    }

    pub fn request_scan(&self, resume: bool) -> Result<Receiver<Result<Folder>>> {
        let (reply, rx) = mpsc::sync_channel(1);
        self.queue
            .send(Work::Scan { resume, reply })
            .map_err(|_| anyhow!("observer stopped"))?;
        Ok(rx)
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

fn debounce(rx: &Receiver<Work>, sweep: Instant) -> Work {
    let deadline = sweep.min(Instant::now() + Duration::from_secs(2));
    while Instant::now() < deadline {
        match rx.recv_timeout(
            Duration::from_millis(250).min(deadline.saturating_duration_since(Instant::now())),
        ) {
            Ok(Work::Hint) => continue,
            Ok(other) => return other,
            Err(_) => break,
        }
    }
    Work::Hint
}

fn attach(
    root: &Path,
    tx: SyncSender<Work>,
    dirty: Arc<Mutex<Dirty>>,
) -> notify::Result<RecommendedWatcher> {
    let mut watcher = RecommendedWatcher::new(
        move |event: notify::Result<Event>| {
            if !event
                .as_ref()
                .is_ok_and(|e| e.kind.is_access() && !e.need_rescan())
            {
                dirty.lock().unwrap().record(event);
                let _ = tx.try_send(Work::Hint);
            }
        },
        Config::default().with_follow_symlinks(false),
    )?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    Ok(watcher)
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{DataChange, Flag};

    fn edit(path: &str) -> Event {
        Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Any))).add_path(path.into())
    }

    #[test]
    fn ambiguous_events_require_a_sweep() {
        for event in [
            Ok(edit("file").set_flag(Flag::Rescan)),
            Ok(edit("file").add_path("another".into())),
            Ok(Event::new(EventKind::Modify(ModifyKind::Any))),
            Ok(Event::new(EventKind::Remove(
                notify::event::RemoveKind::File,
            ))),
            Err(notify::Error::generic("lost stream")),
        ] {
            let mut hints = Dirty::default();
            hints.record(Ok(edit("file")));
            hints.record(event);
            hints.record(Ok(edit("later")));
            assert!(hints.full && hints.paths.is_empty());
        }
    }

    #[test]
    fn periodic_repair_survives_a_busy_wakeup_queue() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("notes");
        let state = tmp.path().join("state");
        std::fs::create_dir(&root)?;
        let mut store = Store::open(&state)?;
        let id = store.register(&root)?.id;
        let folder = store.refresh(&id, false)?;
        // This write predates watcher attachment. No notification can help.
        std::fs::write(root.join("missed"), "offline")?;
        let worker = Worker::spawn(&state, folder, 1)?;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            worker.queue.send(Work::Hint)?;
            std::thread::sleep(Duration::from_millis(50));
            if store.lookup(&id)?.sequence == 1 {
                return Ok(());
            }
        }
        anyhow::bail!("wakeups starved the periodic sweep")
    }

    #[test]
    fn repeated_paths_coalesce_and_overflow_escalates() {
        let mut hints = Dirty::default();
        hints.record(Ok(Event::new(EventKind::Modify(ModifyKind::Metadata(
            notify::event::MetadataKind::Any,
        )))
        .add_path("0".into())));
        for _ in 0..100 {
            hints.record(Ok(edit("0")));
        }
        assert_eq!(hints.paths.len(), 1);
        for i in 1..MAX_EDITS {
            hints.record(Ok(edit(&i.to_string())));
        }
        assert!(!hints.full);
        hints.record(Ok(edit("overflow")));
        assert!(hints.full && hints.paths.is_empty());
    }
}
