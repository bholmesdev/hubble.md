use crate::identity::{Entry, Index, Node, Sample, removed, resolve};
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

fn digest(file: &mut File, expected_stamp: &str) -> Result<String> {
    let mut h = blake3::Hasher::new();
    std::io::copy(file, &mut h)?;
    ensure!(
        stamp(&file.metadata()?) == expected_stamp,
        "file changed while hashing"
    );
    Ok(h.finalize().to_hex().to_string())
}

// Resolve every component from a verified parent descriptor. Never follow a
// replacement link, even if the watcher reports an ordinary content change.
fn open_indexed(root: &Path, expected: &str, chain: &[Node]) -> Result<(File, Metadata)> {
    let mut dir = open_root(root)?;
    ensure!(key(&dir.metadata()?) == expected, "root identity changed");
    let (leaf, ancestors) = chain.split_last().context("missing leaf")?;
    for node in ancestors {
        let entry = &node.entry;
        ensure!(entry.directory, "not an indexed directory");
        dir = openat(
            &dir,
            entry.name.as_str(),
            FLAGS | OFlags::DIRECTORY,
            Mode::empty(),
        )?
        .into();
        ensure!(
            key(&dir.metadata()?) == entry.key,
            "directory identity changed"
        );
    }
    ensure!(!leaf.entry.directory, "directory hint");
    let name = leaf.entry.name.as_str();
    ensure!(
        FileType::from_raw_mode(statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW)?.st_mode)
            == FileType::RegularFile,
        "expected regular file"
    );
    let file: File = openat(&dir, name, FLAGS, Mode::empty())?.into();
    let m = file.metadata()?;
    ensure!(
        m.is_file() && m.nlink() == 1 && key(&m) == leaf.entry.key,
        "file identity changed"
    );
    Ok((file, m))
}

/// Observation.StableSlots: produce a patch only for unchanged bindings.
/// Re-open every path after hashing the entire batch, before publishing any of it.
pub(crate) fn edits(root: &Path, expected: &str, chains: &[Vec<Node>]) -> Result<Index> {
    let mut patch = Index::new();
    for chain in chains {
        let (mut file, m) = open_indexed(root, expected, chain)?;
        let mut node = chain.last().context("missing leaf")?.clone();
        let current = stamp(&m);
        if node.entry.size != m.len() || node.entry.stamp != current {
            node.entry.size = m.len();
            node.entry.stamp = current;
            node.entry.digest = Some(digest(&mut file, &node.entry.stamp)?);
        }
        patch.insert(node.id.clone(), node);
    }
    for chain in chains {
        let (_, m) = open_indexed(root, expected, chain)?;
        let entry = &patch[&chain.last().context("missing leaf")?.id].entry;
        ensure!(
            stamp(&m) == entry.stamp && m.len() == entry.size,
            "file changed during validation"
        );
    }
    Ok(patch)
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
                Some(digest(&mut file, &e.stamp)?)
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
