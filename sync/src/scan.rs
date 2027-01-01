use crate::identity::{Entry, Index, Node, Sample, removed, resolve};
use anyhow::{Context, Result, ensure};
use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, Stat, openat, statat};
use std::{
    collections::HashMap,
    ffi::CStr,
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
    #[cfg(target_os = "macos")]
    let _policy = crate::macos::without_downloads()?;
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

/// A cloud placeholder has a real identity and size, but no local bytes.
/// Never open it, even to obtain metadata. A later scan can fill its digest.
struct Observed {
    file: Option<File>,
    key: String,
    size: u64,
    stamp: String,
    directory: bool,
    links: u64,
}

impl Observed {
    fn inspect(dir: &File, name: &CStr, stat: &Stat) -> Result<Self> {
        #[cfg(target_os = "macos")]
        {
            const SF_DATALESS: u32 = 0x40000000;
            if stat.st_flags & SF_DATALESS != 0 {
                ensure!(
                    FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile,
                    "cloud directory unavailable"
                );
                // Match key() and stamp() for a later local copy of this inode.
                let birth = u128::try_from(stat.st_birthtime)
                    .ok()
                    .map(|s| s * 1_000_000_000 + stat.st_birthtime_nsec as u128);
                return Ok(Self {
                    file: None,
                    key: format!("{}:{}:{birth:?}", stat.st_dev as u64, stat.st_ino),
                    size: stat.st_size.try_into()?,
                    stamp: format!(
                        "{}:{}:{}:{}",
                        stat.st_mtime, stat.st_mtime_nsec, stat.st_ctime, stat.st_ctime_nsec
                    ),
                    directory: false,
                    links: stat.st_nlink.into(),
                });
            }
        }
        let file: File = openat(dir, name, FLAGS, Mode::empty())?.into();
        let m = file.metadata()?;
        ensure!(
            (m.is_dir() && FileType::from_raw_mode(stat.st_mode) == FileType::Directory)
                || (m.is_file() && FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile),
            "object type changed during scan"
        );
        Ok(Self {
            file: Some(file),
            key: key(&m),
            size: m.len(),
            stamp: stamp(&m),
            directory: m.is_dir(),
            links: m.nlink(),
        })
    }

    fn update(&mut self, entry: &mut Entry, previous: Option<&Entry>) -> Result<()> {
        entry.size = self.size;
        entry.stamp.clone_from(&self.stamp);
        entry.digest = match &mut self.file {
            None => None,
            Some(file) => match previous
                .filter(|p| p.stamp == self.stamp && p.size == self.size)
                .and_then(|p| p.digest.as_ref())
            {
                Some(hash) => Some(hash.clone()),
                None => Some(digest(file, &self.stamp)?),
            },
        };
        Ok(())
    }
}

// Resolve every component from a verified parent descriptor. Never follow a
// replacement link, even if the watcher reports an ordinary content change.
fn open_indexed(root: &Path, expected: &str, chain: &[Node]) -> Result<Observed> {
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
    let name = std::ffi::CString::new(leaf.entry.name.as_str())?;
    let stat = statat(&dir, &name, AtFlags::SYMLINK_NOFOLLOW)?;
    ensure!(
        FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile,
        "expected regular file"
    );
    let item = Observed::inspect(&dir, &name, &stat)?;
    ensure!(
        item.links == 1 && item.key == leaf.entry.key,
        "file identity changed"
    );
    Ok(item)
}

/// Observation.StableSlots: produce a patch only for unchanged bindings.
/// Re-open every path after hashing the entire batch, before publishing any of it.
pub(crate) fn edits(root: &Path, expected: &str, chains: &[Vec<Node>]) -> Result<Index> {
    #[cfg(target_os = "macos")]
    let _policy = crate::macos::without_downloads()?;
    let mut patch = Index::new();
    for chain in chains {
        let mut item = open_indexed(root, expected, chain)?;
        let leaf = chain.last().context("missing leaf")?;
        let mut node = leaf.clone();
        item.update(&mut node.entry, Some(&leaf.entry))?;
        patch.insert(node.id.clone(), node);
    }
    for chain in chains {
        let item = open_indexed(root, expected, chain)?;
        let entry = &patch[&chain.last().context("missing leaf")?.id].entry;
        ensure!(
            item.stamp == entry.stamp
                && item.size == entry.size
                && item.file.is_some() == entry.digest.is_some(),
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
        let stat = statat(dir, name, AtFlags::SYMLINK_NOFOLLOW)?;
        let ty = FileType::from_raw_mode(stat.st_mode);
        if !matches!(ty, FileType::RegularFile | FileType::Directory) {
            continue;
        }
        let mut item = Observed::inspect(dir, name, &stat)?;
        let directory = item.directory;
        let k = item.key.clone();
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
            item.update(&mut e, cache.get(k.as_str()).copied())?;
        }
        // Package managers link into external stores. Only two paths inside
        // this Folder would make native identity ambiguous.
        ensure!(
            out.insert(k.clone(), e).is_none(),
            "duplicate filesystem identity during scan"
        );
        if directory {
            walk(
                item.file.as_ref().context("directory unavailable")?,
                &k,
                cache,
                out,
            )
            .with_context(|| format!("scanning {name:?}"))?;
        }
    }
    Ok(())
}

fn read<'a>(root: &Path, expected: &str, cache: impl Iterator<Item = &'a Entry>) -> Result<Sample> {
    #[cfg(target_os = "macos")]
    let _policy = crate::macos::without_downloads()?;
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

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use crate::identity::changes;

    #[test]
    fn cloud_files_keep_identity_without_opening_and_hash_when_local() -> Result<()> {
        let root = tempfile::tempdir()?;
        let dir = File::open(root.path())?;
        std::fs::write(root.path().join("note"), b"hello")?;
        let stat = statat(&dir, c"note", AtFlags::SYMLINK_NOFOLLOW)?;
        let mut cloud = stat;
        cloud.st_flags |= 0x40000000;
        // A non-existent path ensures this branch never tries to open the file.
        let mut placeholder = Observed::inspect(&dir, c"missing", &cloud)?;
        let local = Observed::inspect(&dir, c"note", &stat)?;
        assert_eq!(placeholder.key, local.key);
        assert_eq!(placeholder.stamp, local.stamp);
        let mut entry = Entry {
            key: local.key.clone(),
            parent: String::new(),
            name: "note".into(),
            directory: false,
            size: 0,
            stamp: String::new(),
            digest: None,
        };
        placeholder.update(&mut entry, None)?;
        assert_eq!(entry.size, 5);
        assert!(entry.digest.is_none());
        let initial = resolve(
            &Index::new(),
            Sample::from([(entry.key.clone(), entry.clone())]),
        )?;
        let node = initial.values().next().unwrap();
        // A download need not change timestamps or size.
        let path = root.path().canonicalize()?;
        let hydrated = edits(&path, &root_key(&path)?, &[vec![node.clone()]])?;
        let previous = &hydrated[&node.id].entry;
        assert_eq!(previous.digest, Some(blake3::hash(b"hello").to_string()));
        assert_eq!(changes(&initial, &hydrated)[0]["type"], "modified");
        placeholder.update(&mut entry, Some(previous))?;
        assert!(entry.digest.is_none());
        let mut updated = initial.clone();
        updated.get_mut(&node.id).unwrap().entry.size += 1;
        assert_eq!(changes(&initial, &updated)[0]["type"], "modified");
        assert!(changes(&initial, &initial).is_empty());
        Ok(())
    }
}
