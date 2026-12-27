#![cfg(windows)]

use anyhow::Result;
use hubble_sync::{identity::Index, scan, store::Store};
use std::{
    fs::{self, OpenOptions},
    os::windows::fs::OpenOptionsExt,
    process::Command,
};

fn junction(link: &std::path::Path, target: &std::path::Path) {
    let status = Command::new("cmd")
        .args([
            "/C",
            "mklink",
            "/J",
            &link.to_string_lossy(),
            &target.to_string_lossy(),
        ])
        .status()
        .expect("create junction");
    assert!(status.success(), "mklink /J failed");
}

fn observe(root: &std::path::Path) -> Result<Index> {
    let key = scan::root_key(root)?;
    scan::observe(root, &key, &Index::new())
}

#[test]
fn moves_and_case_only_renames_keep_file_ids() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().join("notes");
    fs::create_dir(&root)?;
    fs::write(root.join("Draft.md"), "hello")?;
    let first = observe(&root)?;
    let id = first
        .values()
        .find(|n| n.entry.name == "Draft.md")
        .unwrap()
        .id
        .clone();
    fs::create_dir(root.join("books"))?;
    fs::rename(root.join("Draft.md"), root.join("books/Draft.md"))?;
    let moved = scan::observe(&root, &scan::root_key(&root)?, &first)?;
    assert_eq!(
        moved.values().find(|n| n.id == id).unwrap().entry.name,
        "Draft.md"
    );
    fs::rename(root.join("books/Draft.md"), root.join("books/draft.md"))?;
    let renamed = scan::observe(&root, &scan::root_key(&root)?, &moved)?;
    let node = renamed.values().find(|n| n.id == id).unwrap();
    assert_eq!(node.entry.name, "draft.md");
    Ok(())
}

#[test]
fn replace_on_save_keeps_the_logical_id() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().join("notes");
    fs::create_dir(&root)?;
    fs::write(root.join("note.md"), "original")?;
    let first = observe(&root)?;
    let id = first.values().next().unwrap().id.clone();
    fs::write(root.join("note.md.tmp"), "saved")?;
    fs::rename(root.join("note.md.tmp"), root.join("note.md"))?;
    let saved = scan::observe(&root, &scan::root_key(&root)?, &first)?;
    assert_eq!(saved.values().next().unwrap().id, id);
    assert_ne!(
        first.values().next().unwrap().entry.digest,
        saved.values().next().unwrap().entry.digest
    );
    Ok(())
}

#[test]
fn junctions_are_not_traversed() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().join("notes");
    let outside = d.path().join("outside");
    fs::create_dir(&root)?;
    fs::create_dir(&outside)?;
    fs::write(outside.join("secret.md"), "no")?;
    fs::write(root.join("keep.md"), "yes")?;
    junction(&root.join("link"), &outside);
    let sample = observe(&root)?;
    assert_eq!(sample.len(), 1);
    assert_eq!(sample.values().next().unwrap().entry.name, "keep.md");
    Ok(())
}

#[test]
fn locked_files_are_incomplete_observations() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().join("notes");
    fs::create_dir(&root)?;
    fs::write(root.join("note.md"), "held")?;
    let mut store = Store::open(&d.path().join("db"))?;
    let id = store.register(&root)?.id;
    store.refresh(&id, false)?;
    let before = store.snapshot(&id)?;
    let _lock = OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(root.join("note.md"))?;
    assert!(store.refresh(&id, false).is_err());
    assert_eq!(store.list()?[0].status, "incomplete");
    assert_eq!(store.snapshot(&id)?["nodes"], before["nodes"]);
    assert_eq!(store.list()?[0].sequence, 1);
    Ok(())
}

#[test]
fn missing_or_replaced_root_pauses_without_mass_deletes() -> Result<()> {
    let d = tempfile::tempdir()?;
    let path = d.path().join("notes");
    let other = d.path().join("other");
    fs::create_dir(&path)?;
    fs::write(path.join("keep.md"), "data")?;
    let mut store = Store::open(&d.path().join("db"))?;
    let id = store.register(&path)?.id;
    store.refresh(&id, false)?;
    let before = store.snapshot(&id)?;
    fs::rename(&path, &other)?;
    assert_eq!(store.refresh(&id, false)?.status, "unavailable");
    assert_eq!(store.snapshot(&id)?["nodes"], before["nodes"]);
    fs::create_dir(&path)?;
    fs::write(path.join("other.md"), "replacement")?;
    assert_eq!(store.refresh(&id, false)?.status, "mismatch");
    assert_eq!(store.snapshot(&id)?["nodes"], before["nodes"]);
    assert_eq!(store.list()?[0].sequence, 1);
    Ok(())
}
