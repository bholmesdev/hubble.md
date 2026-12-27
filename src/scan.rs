use crate::identity::{Entry, Index, Sample, removed, resolve};
use anyhow::{Context, Result, ensure};
use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, openat, statat};
use std::{
    collections::HashMap,
    fs::{File, Metadata},
    os::unix::fs::MetadataExt,
    path::{Component, Path},
    time::Duration,
};

const FLAGS: OFlags = OFlags::RDONLY
    .union(OFlags::CLOEXEC)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK);

/// Open every component relative to its parent. A symlink swapped in between
/// enumeration and open must never redirect reads outside the registered tree.
fn open_root(path: &Path) -> Result<File> {
    let mut file = File::open("/")?;
    for part in path.components() {
        match part {
            Component::RootDir => continue,
            Component::Normal(name) => {
                file = openat(&file, name, FLAGS | OFlags::DIRECTORY, Mode::empty())?.into()
            }
            _ => anyhow::bail!("expected canonical root"),
        }
    }
    Ok(file)
}

fn key(m: &Metadata) -> String {
    let birth = m
        .created()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos());
    format!("{}:{}:{birth:?}", m.dev(), m.ino())
}

pub fn root_key(path: &Path) -> Result<String> {
    Ok(key(&open_root(path)?.metadata()?))
}

fn stamp(m: &Metadata) -> String {
    format!(
        "{}:{}:{}:{}",
        m.mtime(),
        m.mtime_nsec(),
        m.ctime(),
        m.ctime_nsec()
    )
}

fn walk(dir: &File, parent: &str, cache: &HashMap<&str, &Entry>, out: &mut Sample) -> Result<()> {
    for item in Dir::read_from(dir)? {
        let item = item?;
        let name = item.file_name();
        if matches!(name.to_bytes(), b"." | b"..") {
            continue;
        }
        let ty = FileType::from_raw_mode(statat(dir, name, AtFlags::SYMLINK_NOFOLLOW)?.st_mode);
        if !matches!(ty, FileType::RegularFile | FileType::Directory) {
            continue;
        }
        let mut file: File = openat(dir, name, FLAGS, Mode::empty())?.into();
        let m = file.metadata()?;
        let directory = m.is_dir();
        ensure!(directory || m.is_file(), "object type changed during scan");
        let k = key(&m);
        let mut e = Entry {
            key: k.clone(),
            parent: parent.to_owned(),
            name: name.to_str()?.to_string(),
            directory,
            size: 0,
            stamp: String::new(),
            digest: None,
        };
        if !directory {
            e.size = m.len();
            e.stamp = stamp(&m);
            e.digest = if let Some(prev) = cache
                .get(k.as_str())
                .filter(|prev| prev.stamp == e.stamp && prev.size == e.size)
            {
                prev.digest.clone()
            } else {
                let mut h = blake3::Hasher::new();
                std::io::copy(&mut file, &mut h)?;
                ensure!(
                    stamp(&file.metadata()?) == e.stamp,
                    "file changed while hashing"
                );
                Some(h.finalize().to_hex().to_string())
            };
        }
        // Package managers link into external stores. Only two paths inside
        // this Folder would make native identity ambiguous.
        ensure!(
            out.insert(k.clone(), e).is_none(),
            "duplicate filesystem identity during scan"
        );
        if directory {
            walk(&file, &k, cache, out).with_context(|| format!("scanning {name:?}"))?;
        }
    }
    Ok(())
}

fn read<'a>(root: &Path, expected: &str, cache: impl Iterator<Item = &'a Entry>) -> Result<Sample> {
    let dir = open_root(root)?;
    ensure!(key(&dir.metadata()?) == expected, "root identity changed");
    let mut sample = Sample::new();
    walk(
        &dir,
        "",
        &cache.map(|e| (e.key.as_str(), e)).collect(),
        &mut sample,
    )?;
    Ok(sample)
}

/// Recheck all names and stamps, reusing the first pass's file digests.
pub fn observe(root: &Path, expected: &str, old: &Index) -> Result<Index> {
    let sample = read(root, expected, old.values().map(|n| &n.entry))?;
    ensure!(
        read(root, expected, sample.values())? == sample,
        "folder changed during scan"
    );
    resolve(old, sample)
}

/// Publication.Sample. An aborted or contradictory confirmation leaves
/// the old index intact. Never carry deletion evidence across restarts.
pub fn confirm(
    old: &Index,
    mut observe: impl FnMut() -> Result<Index>,
    delay: Duration,
) -> Result<Index> {
    let first = observe()?;
    let missing = removed(old, &first);
    if missing.is_empty() {
        return Ok(first);
    }
    std::thread::sleep(delay);
    let second = observe()?;
    ensure!(
        missing == removed(old, &second),
        "deletion evidence changed; retry scan"
    );
    Ok(second)
}
