use crate::identity::{Entry, Index, Node, Sample, removed, resolve};
use anyhow::{Result, ensure};
use std::{collections::HashMap, path::Path, time::Duration};

#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;

#[cfg(unix)]
use unix as platform;
#[cfg(windows)]
use windows as platform;

pub fn root_key(path: &Path) -> Result<String> {
    platform::root_key(path)
}

pub(crate) fn edits(root: &Path, expected: &str, chains: &[Vec<Node>]) -> Result<Index> {
    platform::edits(root, expected, chains)
}

fn read<'a>(root: &Path, expected: &str, cache: impl Iterator<Item = &'a Entry>) -> Result<Sample> {
    platform::sample(
        root,
        expected,
        &cache
            .map(|e| (e.key.as_str(), e))
            .collect::<HashMap<_, _>>(),
    )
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
