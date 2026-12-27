use crate::identity::{Entry, Index, Node, Sample};
use anyhow::{Context, Result, bail, ensure};
use std::{
    collections::HashMap,
    ffi::OsString,
    fs::File,
    io::{self, Read},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle},
    },
    path::{Path, PathBuf},
    ptr,
};
use windows_sys::Win32::{
    Foundation::{
        ERROR_ACCESS_DENIED, ERROR_LOCK_VIOLATION, ERROR_NO_MORE_FILES, ERROR_SHARING_VIOLATION,
        GetLastError, HANDLE, INVALID_HANDLE_VALUE,
    },
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, CreateFileW, FILE_ATTRIBUTE_DIRECTORY,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_GENERIC_READ, FILE_ID_BOTH_DIR_INFO, FILE_ID_INFO, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, FileIdBothDirectoryInfo, FileIdBothDirectoryRestartInfo, FileIdInfo,
        GetDriveTypeW, GetFileInformationByHandle, GetFileInformationByHandleEx,
        GetVolumeInformationW, GetVolumePathNameW, OPEN_EXISTING,
    },
};

const SHARE: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
const OPEN_FLAGS: u32 = FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT;
const DRIVE_FIXED: u32 = 3;

struct DirEntry {
    name: String,
    attributes: u32,
}

fn wide(path: &Path) -> Vec<u16> {
    let mut encoded: Vec<u16> = path.as_os_str().encode_wide().collect();
    // CreateFile and volume queries need a prefix that skips MAX_PATH and keeps
    // the last component from being rewritten by the Win32 path parser.
    if path.is_absolute()
        && !encoded.starts_with(&[b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16])
        && !encoded.starts_with(&[b'\\' as u16, b'\\' as u16, b'.' as u16, b'\\' as u16])
    {
        let mut prefixed = vec![b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
        prefixed.append(&mut encoded);
        encoded = prefixed;
    }
    encoded.push(0);
    encoded
}

fn open(path: &Path) -> Result<File> {
    let name = wide(path);
    let handle = unsafe {
        CreateFileW(
            name.as_ptr(),
            FILE_GENERIC_READ,
            SHARE,
            ptr::null(),
            OPEN_EXISTING,
            OPEN_FLAGS,
            ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        let code = unsafe { GetLastError() };
        if matches!(
            code,
            ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION | ERROR_ACCESS_DENIED
        ) {
            bail!("entry is locked or inaccessible");
        }
        return Err(io::Error::from_raw_os_error(code as i32).into());
    }
    Ok(unsafe { File::from_raw_handle(handle as _) })
}

fn handle(file: &File) -> HANDLE {
    file.as_raw_handle() as HANDLE
}

fn attributes(file: &File) -> Result<u32> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let ok = unsafe { GetFileInformationByHandle(handle(file), &mut info) };
    ensure!(ok != 0, "could not read file attributes");
    Ok(info.dwFileAttributes)
}

fn file_id(file: &File) -> Result<FILE_ID_INFO> {
    let mut info = FILE_ID_INFO::default();
    let ok = unsafe {
        GetFileInformationByHandleEx(
            handle(file),
            FileIdInfo,
            &mut info as *mut _ as *mut _,
            size_of::<FILE_ID_INFO>() as u32,
        )
    };
    ensure!(ok != 0, "could not read NTFS file identity");
    Ok(info)
}

fn key(info: &FILE_ID_INFO) -> String {
    let id = info
        .FileId
        .Identifier
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    format!("{:016x}:{id}", info.VolumeSerialNumber)
}

fn stamp(file: &File) -> Result<String> {
    let m = file.metadata()?;
    let modified = m
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let created = m
        .created()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Ok(format!("{modified}:{created}:{}", m.len()))
}

fn utf16_name(units: &[u16]) -> Result<String> {
    OsString::from_wide(units)
        .into_string()
        .map_err(|_| anyhow::anyhow!("expected Unicode filename"))
}

fn volume_root(path: &Path) -> Result<PathBuf> {
    let name = wide(path);
    let mut buffer = vec![0u16; 261];
    let ok = unsafe { GetVolumePathNameW(name.as_ptr(), buffer.as_mut_ptr(), buffer.len() as u32) };
    ensure!(ok != 0, "could not resolve volume for {}", path.display());
    let len = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
    Ok(PathBuf::from(OsString::from_wide(&buffer[..len])))
}

fn require_local_ntfs(path: &Path) -> Result<()> {
    let volume = volume_root(path)?;
    let root = wide(&volume);
    ensure!(
        unsafe { GetDriveTypeW(root.as_ptr()) } == DRIVE_FIXED,
        "Hubble Sync supports local NTFS folders only"
    );
    let mut fs_name = [0u16; 32];
    let ok = unsafe {
        GetVolumeInformationW(
            root.as_ptr(),
            ptr::null_mut(),
            0,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
            fs_name.as_mut_ptr(),
            fs_name.len() as u32,
        )
    };
    ensure!(ok != 0, "could not read filesystem type");
    let len = fs_name
        .iter()
        .position(|c| *c == 0)
        .unwrap_or(fs_name.len());
    let kind = utf16_name(&fs_name[..len])?;
    ensure!(
        kind.eq_ignore_ascii_case("NTFS"),
        "Hubble Sync supports local NTFS folders only"
    );
    Ok(())
}

fn list(dir: &File) -> Result<Vec<DirEntry>> {
    let mut entries = Vec::new();
    let mut buffer = vec![0u8; 64 * 1024];
    let mut class = FileIdBothDirectoryRestartInfo;
    loop {
        let ok = unsafe {
            GetFileInformationByHandleEx(
                handle(dir),
                class,
                buffer.as_mut_ptr() as *mut _,
                buffer.len() as u32,
            )
        };
        class = FileIdBothDirectoryInfo;
        if ok == 0 {
            let code = unsafe { GetLastError() };
            if code == ERROR_NO_MORE_FILES {
                break;
            }
            if matches!(
                code,
                ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION | ERROR_ACCESS_DENIED
            ) {
                bail!("entry is locked or inaccessible");
            }
            return Err(io::Error::from_raw_os_error(code as i32).into());
        }
        let mut offset = 0usize;
        loop {
            ensure!(
                offset + size_of::<FILE_ID_BOTH_DIR_INFO>() <= buffer.len(),
                "truncated directory listing"
            );
            let info = unsafe { &*(buffer.as_ptr().add(offset) as *const FILE_ID_BOTH_DIR_INFO) };
            let name_bytes = info.FileNameLength as usize;
            let name_offset = offset + std::mem::offset_of!(FILE_ID_BOTH_DIR_INFO, FileName);
            ensure!(
                name_offset + name_bytes <= buffer.len() && name_bytes % 2 == 0,
                "truncated directory name"
            );
            let units = unsafe {
                std::slice::from_raw_parts(
                    buffer.as_ptr().add(name_offset) as *const u16,
                    name_bytes / 2,
                )
            };
            let name = utf16_name(units)?;
            if name != "." && name != ".." {
                entries.push(DirEntry {
                    name,
                    attributes: info.FileAttributes,
                });
            }
            if info.NextEntryOffset == 0 {
                break;
            }
            offset += info.NextEntryOffset as usize;
        }
    }
    Ok(entries)
}

fn hash(file: &mut File, expected: &str) -> Result<String> {
    let mut hasher = blake3::Hasher::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    ensure!(stamp(file)? == expected, "file changed while hashing");
    Ok(hasher.finalize().to_hex().to_string())
}

fn walk(
    dir: &File,
    dir_path: &Path,
    parent: &str,
    cache: &HashMap<&str, &Entry>,
    out: &mut Sample,
) -> Result<()> {
    for item in list(dir)? {
        // Junctions and symlinks stay out of the tree so a later swap cannot
        // pull reads outside the registered Folder.
        if item.attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            continue;
        }
        let directory = item.attributes & FILE_ATTRIBUTE_DIRECTORY != 0;
        let path = dir_path.join(&item.name);
        let mut file = open(&path).with_context(|| format!("opening {}", path.display()))?;
        if attributes(&file)? & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            continue;
        }
        let info = file_id(&file)?;
        let meta = file.metadata()?;
        ensure!(
            meta.file_type().is_dir() == directory,
            "object type changed during scan"
        );
        ensure!(
            directory || meta.is_file(),
            "object type changed during scan"
        );
        let k = key(&info);
        let mut e = Entry {
            key: k.clone(),
            parent: parent.to_owned(),
            name: item.name.clone(),
            directory,
            size: 0,
            stamp: String::new(),
            digest: None,
        };
        if !directory {
            e.size = meta.len();
            e.stamp = stamp(&file)?;
            e.digest = if let Some(prev) = cache
                .get(k.as_str())
                .filter(|prev| prev.stamp == e.stamp && prev.size == e.size)
            {
                prev.digest.clone()
            } else {
                Some(hash(&mut file, &e.stamp)?)
            };
        }
        ensure!(
            out.insert(k.clone(), e).is_none(),
            "duplicate filesystem identity during scan"
        );
        if directory {
            walk(&file, &path, &k, cache, out)
                .with_context(|| format!("scanning {}", item.name))?;
        }
    }
    Ok(())
}

fn open_root(path: &Path) -> Result<(File, PathBuf)> {
    require_local_ntfs(path)?;
    let file = open(path)?;
    ensure!(
        attributes(&file)? & FILE_ATTRIBUTE_REPARSE_POINT == 0,
        "registered root is a reparse point"
    );
    let meta = file.metadata()?;
    ensure!(meta.is_dir(), "expected canonical root");
    Ok((file, path.to_path_buf()))
}

pub fn root_key(path: &Path) -> Result<String> {
    let (file, _) = open_root(path)?;
    Ok(key(&file_id(&file)?))
}

pub fn sample(root: &Path, expected: &str, cache: &HashMap<&str, &Entry>) -> Result<Sample> {
    let (dir, path) = open_root(root)?;
    ensure!(key(&file_id(&dir)?) == expected, "root identity changed");
    let mut sample = Sample::new();
    walk(&dir, &path, "", cache, &mut sample)?;
    Ok(sample)
}

fn handle_info(file: &File) -> Result<BY_HANDLE_FILE_INFORMATION> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let ok = unsafe { GetFileInformationByHandle(handle(file), &mut info) };
    ensure!(ok != 0, "could not read file attributes");
    Ok(info)
}

// Open every component from a verified parent. Never follow a replacement
// reparse point, even if the watcher reports an ordinary content change.
fn open_indexed(root: &Path, expected: &str, chain: &[Node]) -> Result<(File, PathBuf)> {
    let (dir, mut path) = open_root(root)?;
    ensure!(key(&file_id(&dir)?) == expected, "root identity changed");
    let (leaf, ancestors) = chain.split_last().context("missing leaf")?;
    for node in ancestors {
        let entry = &node.entry;
        ensure!(entry.directory, "not an indexed directory");
        path = path.join(&entry.name);
        let next = open(&path)?;
        let attrs = attributes(&next)?;
        ensure!(
            attrs & FILE_ATTRIBUTE_REPARSE_POINT == 0 && next.metadata()?.is_dir(),
            "directory identity changed"
        );
        ensure!(
            key(&file_id(&next)?) == entry.key,
            "directory identity changed"
        );
    }
    ensure!(!leaf.entry.directory, "directory hint");
    path = path.join(&leaf.entry.name);
    let file = open(&path)?;
    let attrs = attributes(&file)?;
    ensure!(
        attrs & FILE_ATTRIBUTE_REPARSE_POINT == 0 && attrs & FILE_ATTRIBUTE_DIRECTORY == 0,
        "expected regular file"
    );
    let meta = file.metadata()?;
    ensure!(
        meta.is_file()
            && handle_info(&file)?.nNumberOfLinks == 1
            && key(&file_id(&file)?) == leaf.entry.key,
        "file identity changed"
    );
    Ok((file, path))
}

/// Observation.StableSlots: produce a patch only for unchanged bindings.
/// Re-open every path after hashing the entire batch, before publishing any of it.
pub fn edits(root: &Path, expected: &str, chains: &[Vec<Node>]) -> Result<Index> {
    let mut patch = Index::new();
    for chain in chains {
        let (mut file, _) = open_indexed(root, expected, chain)?;
        let mut node = chain.last().context("missing leaf")?.clone();
        let meta = file.metadata()?;
        let current = stamp(&file)?;
        if node.entry.size != meta.len() || node.entry.stamp != current {
            node.entry.size = meta.len();
            node.entry.stamp = current;
            node.entry.digest = Some(hash(&mut file, &node.entry.stamp)?);
        }
        patch.insert(node.id.clone(), node);
    }
    for chain in chains {
        let (file, _) = open_indexed(root, expected, chain)?;
        let entry = &patch[&chain.last().context("missing leaf")?.id].entry;
        ensure!(
            stamp(&file)? == entry.stamp && file.metadata()?.len() == entry.size,
            "file changed during validation"
        );
    }
    Ok(patch)
}
