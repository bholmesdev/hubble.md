//! Protocol v1 uses a single request per local stream. A watch request keeps
//! its stream open. Every successful frame contains an existing CLI value.
use crate::{Command, observer::Worker};
use anyhow::{Context, Result, bail, ensure};
use hubble_sync::store::{Folder, SCHEMA_VERSION, Store};
#[cfg(unix)]
use rustix::event::{PollFd, PollFlags, Timespec, poll};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
#[cfg(unix)]
use std::io::ErrorKind;
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, mpsc::RecvTimeoutError},
    time::Duration,
};

#[cfg(unix)]
use std::os::unix::{
    fs::{FileTypeExt, MetadataExt, PermissionsExt},
    net::{UnixListener, UnixStream},
};

#[cfg(unix)]
const SOCKET: &str = "ss.sock";
#[cfg(windows)]
const PIPE_FILE: &str = "ss.pipe";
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

    fn request<S: Read + Write>(&self, command: Command, stream: &mut S) -> Result<()> {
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

fn send(stream: &mut impl Write, value: &Value) -> Result<()> {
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

fn read_frame(stream: &mut impl Read) -> Result<Vec<u8>> {
    let mut frame = Vec::new();
    BufReader::new(stream.take(65536)).read_until(b'\n', &mut frame)?;
    ensure!(frame.ends_with(b"\n"), "invalid or oversized frame");
    Ok(frame)
}

fn handle<S: Read + Write>(service: &Service, stream: &mut S) -> Result<()> {
    let frame = read_frame(stream)?;
    let request: Request = serde_json::from_slice(&frame)?;
    ensure!(request.version == VERSION, "unsupported protocol version");
    service.request(request.command, stream)
}

#[cfg(windows)]
fn serve<S: Read + Write + Send + 'static>(service: Arc<Service>, mut stream: S) {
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

#[cfg(unix)]
fn private(state: &Path) -> Result<()> {
    let m = fs::metadata(state)?;
    ensure!(
        m.uid() == rustix::process::geteuid().as_raw() && m.mode() & 0o077 == 0,
        "daemon requires a private state directory owned by the current user (mode 0700)"
    );
    Ok(())
}

#[cfg(unix)]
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
    fs::set_permissions(&socket, PermissionsExt::from_mode(0o600))?;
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
                s.set_read_timeout(Some(Duration::from_secs(5)))?;
                s.set_write_timeout(Some(Duration::from_secs(15)))?;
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

#[cfg(unix)]
fn connect(state: &Path) -> Result<Option<UnixStream>> {
    let path = state.join(SOCKET);
    if !path.exists() {
        return Ok(None);
    }
    match UnixStream::connect(path) {
        Ok(s) => Ok(Some(s)),
        Err(e) if matches!(e.kind(), ErrorKind::ConnectionRefused | ErrorKind::NotFound) => {
            Ok(None)
        }
        Err(e) => Err(e.into()),
    }
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::{
        ffi::OsString,
        os::windows::{
            ffi::{OsStrExt, OsStringExt},
            io::{FromRawHandle, RawHandle},
        },
        ptr,
    };
    use windows_sys::Win32::{
        Foundation::{
            CloseHandle, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, ERROR_PIPE_LISTENING, GENERIC_READ,
            GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE, LocalFree,
        },
        Security::{
            ACCESS_ALLOWED_ACE, ACL, ACL_SIZE_INFORMATION, AclSizeInformation,
            Authorization::{
                ConvertSecurityDescriptorToStringSecurityDescriptorW, ConvertSidToStringSidW,
                ConvertStringSecurityDescriptorToSecurityDescriptorW, EXPLICIT_ACCESS_W,
                GetNamedSecurityInfoW, SE_FILE_OBJECT, SET_ACCESS, SetEntriesInAclW,
                SetNamedSecurityInfoW, TRUSTEE_IS_SID, TRUSTEE_IS_USER, TRUSTEE_W,
            },
            DACL_SECURITY_INFORMATION, EqualSid, GetAce, GetAclInformation, GetTokenInformation,
            OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES,
            SUB_CONTAINERS_AND_OBJECTS_INHERIT, TOKEN_QUERY, TOKEN_USER, TokenUser,
        },
        Storage::FileSystem::{
            CreateFileW, FILE_ALL_ACCESS, FILE_FLAG_FIRST_PIPE_INSTANCE, OPEN_EXISTING,
            PIPE_ACCESS_DUPLEX,
        },
        System::{
            Pipes::{
                ConnectNamedPipe, CreateNamedPipeW, PIPE_NOWAIT, PIPE_READMODE_BYTE,
                PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
                SetNamedPipeHandleState, WaitNamedPipeW,
            },
            SystemServices::ACCESS_ALLOWED_ACE_TYPE,
            Threading::{GetCurrentProcess, OpenProcessToken},
        },
    };

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn wide_path(path: &Path) -> Vec<u16> {
        let mut encoded: Vec<u16> = path.as_os_str().encode_wide().collect();
        encoded.push(0);
        encoded
    }

    fn user() -> Result<(Vec<u8>, String)> {
        unsafe {
            let mut token = ptr::null_mut();
            ensure!(
                OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) != 0,
                "could not read the current user token"
            );
            let mut needed = 0u32;
            GetTokenInformation(token, TokenUser, ptr::null_mut(), 0, &mut needed);
            let mut buffer = vec![0u8; needed as usize];
            let ok = GetTokenInformation(
                token,
                TokenUser,
                buffer.as_mut_ptr() as *mut _,
                needed,
                &mut needed,
            );
            CloseHandle(token);
            ensure!(ok != 0, "could not read the current user SID");
            let sid = (*(buffer.as_ptr() as *const TOKEN_USER)).User.Sid;
            Ok((buffer, sid_string(sid)?))
        }
    }

    fn user_sid() -> Result<String> {
        Ok(user()?.1)
    }

    fn last_error(op: &str) -> anyhow::Error {
        anyhow::anyhow!("{op}: {}", std::io::Error::last_os_error())
    }

    fn sid_string(sid: windows_sys::Win32::Security::PSID) -> Result<String> {
        let mut text = ptr::null_mut();
        ensure!(
            unsafe { ConvertSidToStringSidW(sid, &mut text) } != 0,
            "could not format a Windows SID"
        );
        let mut len = 0;
        unsafe {
            while *text.add(len) != 0 {
                len += 1;
            }
        }
        let value = OsString::from_wide(unsafe { std::slice::from_raw_parts(text, len) })
            .into_string()
            .map_err(|_| anyhow::anyhow!("expected Unicode SID"))?;
        unsafe { LocalFree(text as _) };
        Ok(value)
    }

    fn descriptor(sddl: &str) -> Result<PSECURITY_DESCRIPTOR> {
        let mut sd = ptr::null_mut();
        let text = wide(sddl);
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                text.as_ptr(),
                1,
                &mut sd,
                ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(last_error("could not build a private Windows ACL"));
        }
        Ok(sd)
    }

    pub fn restrict(path: &Path) -> Result<()> {
        let (buffer, _) = user()?;
        let sid = unsafe { (*(buffer.as_ptr() as *const TOKEN_USER)).User.Sid };
        let access = EXPLICIT_ACCESS_W {
            grfAccessPermissions: FILE_ALL_ACCESS,
            grfAccessMode: SET_ACCESS,
            grfInheritance: SUB_CONTAINERS_AND_OBJECTS_INHERIT,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: ptr::null_mut(),
                MultipleTrusteeOperation: 0,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_USER,
                ptstrName: sid as _,
            },
        };
        let mut acl = ptr::null_mut();
        let built = unsafe { SetEntriesInAclW(1, &access, ptr::null(), &mut acl) };
        if built != 0 {
            return Err(anyhow::anyhow!(
                "could not build a private Windows ACL: {}",
                std::io::Error::from_raw_os_error(built as i32)
            ));
        }
        let mut name = wide_path(path);
        let status = unsafe {
            SetNamedSecurityInfoW(
                name.as_mut_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION
                    | windows_sys::Win32::Security::PROTECTED_DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                acl,
                ptr::null(),
            )
        };
        unsafe { LocalFree(acl as _) };
        if status != 0 {
            return Err(anyhow::anyhow!(
                "could not make the state directory private: {}",
                std::io::Error::from_raw_os_error(status as i32)
            ));
        }
        Ok(())
    }

    fn dacl_text(sd: PSECURITY_DESCRIPTOR) -> String {
        let mut sddl = ptr::null_mut();
        let converted = unsafe {
            ConvertSecurityDescriptorToStringSecurityDescriptorW(
                sd,
                1,
                DACL_SECURITY_INFORMATION,
                &mut sddl,
                ptr::null_mut(),
            )
        };
        if converted == 0 {
            return String::new();
        }
        let mut len = 0;
        unsafe {
            while *sddl.add(len) != 0 {
                len += 1;
            }
        }
        let text = OsString::from_wide(unsafe { std::slice::from_raw_parts(sddl, len) })
            .into_string()
            .unwrap_or_default();
        unsafe { LocalFree(sddl as _) };
        text
    }

    fn grants_only(dacl: *mut ACL, user: PSID) -> bool {
        if dacl.is_null() {
            return false;
        }
        let mut info = ACL_SIZE_INFORMATION::default();
        let read = unsafe {
            GetAclInformation(
                dacl,
                (&mut info as *mut ACL_SIZE_INFORMATION).cast(),
                size_of::<ACL_SIZE_INFORMATION>() as u32,
                AclSizeInformation,
            )
        };
        if read == 0 || info.AceCount == 0 {
            return false;
        }
        for index in 0..info.AceCount {
            let mut ace = ptr::null_mut();
            if unsafe { GetAce(dacl, index, &mut ace) } == 0 {
                return false;
            }
            let allowed = unsafe { &*(ace as *const ACCESS_ALLOWED_ACE) };
            if u32::from(allowed.Header.AceType) != ACCESS_ALLOWED_ACE_TYPE {
                return false;
            }
            // The SID sits at SidStart; SDDL may later print that same SID as LA.
            let trustee = ptr::addr_of!(allowed.SidStart)
                .cast_mut()
                .cast::<core::ffi::c_void>();
            if unsafe { EqualSid(trustee, user) } == 0 {
                return false;
            }
        }
        true
    }

    pub fn private(state: &Path) -> Result<()> {
        let (buffer, sid) = user()?;
        let user = unsafe { (*(buffer.as_ptr() as *const TOKEN_USER)).User.Sid };
        let name = wide_path(state);
        let mut owner = ptr::null_mut();
        let mut dacl = ptr::null_mut();
        let mut sd = ptr::null_mut();
        let status = unsafe {
            GetNamedSecurityInfoW(
                name.as_ptr(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &mut owner,
                ptr::null_mut(),
                &mut dacl,
                ptr::null_mut(),
                &mut sd,
            )
        };
        if status != 0 {
            return Err(anyhow::anyhow!(
                "could not read state directory access: {}",
                std::io::Error::from_raw_os_error(status as i32)
            ));
        }
        let owner_sid = sid_string(owner).unwrap_or_default();
        let acl = dacl_text(sd);
        let exclusive = grants_only(dacl, user);
        unsafe { LocalFree(sd as _) };
        // GitHub windows-latest and other elevated accounts often leave
        // Administrators as the owner. Privacy is the user-only DACL.
        let owned = owner_sid == sid || owner_sid == "S-1-5-32-544";
        ensure!(
            owned && exclusive,
            "daemon requires a private state directory usable only by the current user (owner {owner_sid}, acl {acl})"
        );
        Ok(())
    }

    fn pipe_name(state: &Path) -> Result<String> {
        // Named pipes are machine-wide. Hash the canonical state path so two
        // daemons never share a pipe, and fold case because NTFS paths do.
        let canonical = state.canonicalize()?;
        let digest = blake3::hash(canonical.to_string_lossy().to_lowercase().as_bytes());
        Ok(format!(r"\\.\pipe\hubble-sync-{}", &digest.to_hex()[..16]))
    }

    fn pipe_attrs() -> Result<(SECURITY_ATTRIBUTES, PSECURITY_DESCRIPTOR)> {
        let sid = user_sid()?;
        let sd = descriptor(&format!("D:P(A;;GA;;;{sid})"))?;
        Ok((
            SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: sd,
                bInheritHandle: 0,
            },
            sd,
        ))
    }

    fn create_pipe(name: &str, first: bool, nowait: bool) -> Result<File> {
        let (attrs, sd) = pipe_attrs()?;
        let mut open_mode = PIPE_ACCESS_DUPLEX;
        if first {
            open_mode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
        }
        let mut pipe_mode =
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;
        if nowait {
            pipe_mode |= PIPE_NOWAIT;
        }
        let handle = unsafe {
            CreateNamedPipeW(
                wide(name).as_ptr(),
                open_mode,
                pipe_mode,
                PIPE_UNLIMITED_INSTANCES,
                65536,
                65536,
                0,
                &attrs,
            )
        };
        unsafe { LocalFree(sd as _) };
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return Err(last_error("could not create the Hubble Sync named pipe"));
        }
        Ok(unsafe { File::from_raw_handle(handle as RawHandle) })
    }

    fn set_blocking(pipe: &File) -> Result<()> {
        let handle = std::os::windows::io::AsRawHandle::as_raw_handle(pipe) as HANDLE;
        let mode = PIPE_READMODE_BYTE | PIPE_WAIT;
        let ok = unsafe { SetNamedPipeHandleState(handle, &mode, ptr::null(), ptr::null()) };
        if ok == 0 {
            return Err(last_error(
                "could not restore blocking Hubble Sync pipe I/O",
            ));
        }
        Ok(())
    }

    pub fn run(state: PathBuf, interval: u64) -> Result<()> {
        let seconds = std::env::var("HUBBLE_SYNC_IDLE_TIMEOUT_SECS")
            .unwrap_or_else(|_| "0".into())
            .parse::<u32>()
            .context("expected an idle timeout in seconds")?;
        ensure!(seconds <= 86400, "idle timeout cannot exceed one day");
        let mut timeout = (seconds > 0).then_some(Duration::from_secs(seconds.into()));
        // Only app-managed launches inherit a lifetime pipe. EOF shortens the
        // idle grace period without interrupting shared or persistent observers.
        let owner = std::env::var("HUBBLE_SYNC_OWNER_PIPE").as_deref() == Ok("1");
        let owner_gone = Arc::new(std::sync::atomic::AtomicBool::new(false));
        if owner {
            let owner_gone = owner_gone.clone();
            std::thread::spawn(move || {
                let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
                owner_gone.store(true, std::sync::atomic::Ordering::Release);
            });
        }
        fs::create_dir_all(&state)?;
        restrict(&state)?;
        private(&state)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(state.join("daemon.lock"))?;
        lock.try_lock()
            .context("another daemon owns this state directory")?;
        let db = Store::open(&state)?;
        let service = Arc::new(Service::new(state.clone(), interval));
        for folder in db.list()?.into_iter().filter(|f| f.persistent) {
            service.with_worker(&db, &folder.id, |worker| {
                worker.wake();
                Ok(())
            })?;
        }
        let name = pipe_name(&state)?;
        let marker = state.join(PIPE_FILE);
        fs::write(&marker, &name)?;
        restrict(&marker)?;
        eprintln!("Hubble Sync listening on {name}");
        let mut first = true;
        let mut idle_since = None;
        loop {
            if owner_gone.load(std::sync::atomic::Ordering::Acquire) {
                timeout = Some(Duration::ZERO);
            }
            // Named pipes have no poll(). Nonblocking accept lets an idle
            // SDK-launched daemon notice the timeout or a closed owner pipe
            // without a client.
            let nowait = timeout.is_some() || owner;
            let pipe = create_pipe(&name, first, nowait)?;
            first = false;
            let handle = std::os::windows::io::AsRawHandle::as_raw_handle(&pipe) as HANDLE;
            let mut accepted = false;
            loop {
                if owner_gone.load(std::sync::atomic::Ordering::Acquire) {
                    timeout = Some(Duration::ZERO);
                }
                let connected = unsafe { ConnectNamedPipe(handle, ptr::null_mut()) };
                if connected != 0 {
                    accepted = true;
                    break;
                }
                let code = unsafe { windows_sys::Win32::Foundation::GetLastError() };
                if code == ERROR_PIPE_CONNECTED {
                    accepted = true;
                    break;
                }
                if let Some(timeout) = timeout
                    && code == ERROR_PIPE_LISTENING
                {
                    let idle = Arc::strong_count(&service) == 1
                        && service.workers.lock().unwrap().is_empty();
                    if idle {
                        let started = idle_since.get_or_insert_with(std::time::Instant::now);
                        if started.elapsed() >= timeout {
                            fs::remove_file(&marker)?;
                            return Ok(());
                        }
                    } else {
                        idle_since = None;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                if owner && code == ERROR_PIPE_LISTENING {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                eprintln!("Accept failed: {code}");
                idle_since = None;
                break;
            }
            if !accepted {
                continue;
            }
            idle_since = None;
            if nowait {
                set_blocking(&pipe)?;
            }
            if Arc::strong_count(&service) > 128 {
                continue;
            }
            serve(service.clone(), pipe);
        }
    }

    pub fn connect(state: &Path) -> Result<Option<File>> {
        let marker = state.join(PIPE_FILE);
        if !marker.exists() {
            return Ok(None);
        }
        let name = fs::read_to_string(&marker)?.trim().to_owned();
        let wide_name = wide(&name);
        for _ in 0..20 {
            let handle = unsafe {
                CreateFileW(
                    wide_name.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    0,
                    ptr::null(),
                    OPEN_EXISTING,
                    0,
                    ptr::null_mut(),
                )
            };
            if handle != INVALID_HANDLE_VALUE && !handle.is_null() {
                return Ok(Some(unsafe { File::from_raw_handle(handle as RawHandle) }));
            }
            let code = unsafe { windows_sys::Win32::Foundation::GetLastError() };
            if code == ERROR_PIPE_BUSY {
                unsafe { WaitNamedPipeW(wide_name.as_ptr(), 200) };
                continue;
            }
            if matches!(
                code,
                windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND
                    | windows_sys::Win32::Foundation::ERROR_PIPE_NOT_CONNECTED
            ) {
                return Ok(None);
            }
            return Err(std::io::Error::from_raw_os_error(code as i32).into());
        }
        Ok(None)
    }
}

#[cfg(windows)]
fn private(state: &Path) -> Result<()> {
    win::private(state)
}

#[cfg(windows)]
pub fn run(state: PathBuf, interval: u64) -> Result<()> {
    win::run(state, interval)
}

#[cfg(windows)]
fn connect(state: &Path) -> Result<Option<File>> {
    win::connect(state)
}

/// Do not retry a mutation locally after a lost response.
pub fn forward(state: &Path, command: &Command) -> Result<bool> {
    let Some(mut stream) = connect(state)? else {
        return Ok(false);
    };
    private(state)?;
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
