use anyhow::Result;
use hubble_sync::{identity::Index, scan, store::Store};
use serde_json::Value;
use std::{collections::BTreeMap, fs, time::Duration};

#[cfg(unix)]
use std::os::unix::fs::symlink;

#[test]
fn replay_after_restart_matches_tree() -> Result<()> {
    let d = tempfile::tempdir()?;
    let path = d.path().join("notes");
    let db = d.path().join("db");
    fs::create_dir_all(path.join("drafts"))?;
    fs::write(path.join("drafts/a"), "original")?;
    #[cfg(unix)]
    symlink(&db, path.join("excluded"))?;
    let mut store = Store::open(&db)?;
    let id = store.register(&path)?.id;
    assert_eq!(store.register(&path.join("drafts/.."))?.id, id);
    assert_eq!(store.refresh(&id, false)?.sequence, 1);
    let initial = store.snapshot(&id)?;
    assert_eq!(initial["nodes"].as_array().unwrap().len(), 2);
    let original = initial["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == "a")
        .unwrap()["id"]
        .clone();
    drop(store);
    fs::rename(path.join("drafts"), path.join("books"))?;
    let mut store = Store::open(&db)?;
    assert_eq!(store.refresh(&id, false)?.sequence, 2);
    let batch = store.events(&id, 1)?;
    let delta = batch["batches"][0]["changes"].as_array().unwrap();
    assert_eq!(delta.len(), 1);
    assert_eq!(delta[0]["type"], "renamed");
    fs::write(path.join("tmp"), "replacement")?;
    fs::rename(path.join("tmp"), path.join("books/a"))?;
    assert_eq!(store.refresh(&id, false)?.sequence, 3);
    assert_eq!(
        store.events(&id, 2)?["batches"][0]["changes"][0]["node"]["id"],
        original
    );
    fs::rename(path.join("books/a"), path.join("b"))?;
    fs::write(path.join("books/a"), "another")?;
    store.refresh(&id, false)?;
    fs::remove_file(path.join("books/a"))?;
    assert_eq!(store.refresh(&id, false)?.sequence, 5);
    assert_eq!(store.refresh(&id, false)?.sequence, 5);
    let mut replay = BTreeMap::new();
    for batch in store.events(&id, 0)?["batches"].as_array().unwrap() {
        for event in batch["changes"].as_array().unwrap() {
            if event["type"] == "deleted" {
                replay.remove(event["id"].as_str().unwrap());
            } else {
                let node = &event["node"];
                replay.insert(node["id"].as_str().unwrap().to_string(), node.clone());
            }
        }
    }
    assert_eq!(replay[original.as_str().unwrap()]["name"], "b");
    assert_eq!(
        Value::Array(replay.into_values().collect()),
        store.snapshot(&id)?["nodes"]
    );
    Ok(())
}

#[test]
fn replacement_root_latches_across_restart() -> Result<()> {
    let d = tempfile::tempdir()?;
    let path = d.path().join("notes");
    let other = d.path().join("other");
    let db = d.path().join("db");
    fs::create_dir(&path)?;
    fs::write(path.join("keep"), "data")?;
    let mut store = Store::open(&db)?;
    let id = store.register(&path)?.id;
    store.refresh(&id, false)?;
    let before = store.snapshot(&id)?;
    fs::rename(&path, &other)?;
    assert_eq!(store.refresh(&id, false)?.status, "unavailable");
    fs::create_dir(&path)?;
    assert_eq!(store.refresh(&id, false)?.status, "mismatch");
    assert_eq!(store.refresh(&id, true)?.status, "mismatch");
    drop(store);
    fs::remove_dir(&path)?;
    fs::rename(&other, &path)?;
    let mut store = Store::open(&db)?;
    assert_eq!(store.refresh(&id, false)?.status, "mismatch");
    assert_eq!(store.refresh(&id, true)?.status, "available");
    assert_eq!(store.snapshot(&id)?, before);
    store.forget(&id)?;
    assert_eq!(fs::read(path.join("keep"))?, b"data");
    Ok(())
}

#[test]
fn one_false_empty_scan_does_not_retire_a_moving_file() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().canonicalize()?;
    fs::write(root.join("a"), "x")?;
    let key = scan::root_key(&root)?;
    let initial = scan::observe(&root, &key, &Index::new())?;
    fs::rename(root.join("a"), root.join("b"))?;
    let moved = scan::observe(&root, &key, &initial)?;
    let mut samples = [Index::new(), moved.clone()].into_iter();
    assert!(scan::confirm(&initial, || Ok(samples.next().unwrap()), Duration::ZERO).is_err());
    assert_eq!(initial.keys().next(), moved.keys().next());
    Ok(())
}

#[test]
fn external_hard_link_has_one_identity_inside_folder() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().canonicalize()?.join("folder");
    fs::create_dir(&root)?;
    fs::write(d.path().join("store"), "data")?;
    fs::hard_link(d.path().join("store"), root.join("linked"))?;
    let key = scan::root_key(&root)?;
    let sample = scan::observe(&root, &key, &Index::new())?;
    assert_eq!(sample.len(), 1);
    fs::rename(root.join("linked"), root.join("renamed"))?;
    let moved = scan::observe(&root, &key, &sample)?;
    assert_eq!(sample.keys().next(), moved.keys().next());
    Ok(())
}

#[test]
fn incomplete_observation_preserves_the_index() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().join("folder");
    fs::create_dir(&root)?;
    fs::write(root.join("a"), "x")?;
    let mut store = Store::open(&d.path().join("db"))?;
    let id = store.register(&root)?.id;
    store.refresh(&id, false)?;
    fs::remove_file(root.join("a"))?;
    fs::write(root.join("b"), "y")?;
    fs::hard_link(root.join("b"), root.join("c"))?;
    assert!(store.refresh(&id, false).is_err());
    assert_eq!(store.snapshot(&id)?["nodes"][0]["name"], "a");
    assert_eq!(store.list()?[0].sequence, 1);
    Ok(())
}

#[test]
fn bounded_log_and_independent_overlapping_roots() -> Result<()> {
    let d = tempfile::tempdir()?;
    let a = d.path().join("a");
    let b = a.join("b");
    fs::create_dir_all(&b)?;
    let mut s = Store::open(&d.path().join("state"))?;
    let outer = s.register(&a)?.id;
    let inner = s.register(&b)?.id;
    s.refresh(&outer, false)?;
    for i in 1..=129 {
        fs::write(b.join("x"), vec![1; i])?;
        s.refresh(&inner, false)?;
    }
    assert_eq!(s.events(&inner, 0)?["type"], "resyncRequired");
    assert_eq!(
        s.events(&inner, 1)?["batches"].as_array().unwrap().len(),
        128
    );
    assert_eq!(s.snapshot(&outer)?["nodes"].as_array().unwrap().len(), 1);
    Ok(())
}

#[test]
fn failed_event_insert_rolls_back_nodes_and_sequence() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().join("notes");
    let db = d.path().join("db");
    fs::create_dir(&root)?;
    let mut store = Store::open(&db)?;
    let id = store.register(&root)?.id;
    store.refresh(&id, false)?;
    let initial = store.snapshot(&id)?;
    let conn = rusqlite::Connection::open(db.join("index.sqlite"))?;
    conn.execute_batch("CREATE TRIGGER fail BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'interrupted'); END;")?;
    fs::write(root.join("note"), "new")?;
    assert!(store.refresh(&id, false).is_err());
    drop(store);
    let mut store = Store::open(&db)?;
    assert_eq!(store.snapshot(&id)?, initial);
    conn.execute_batch("DROP TRIGGER fail")?;
    assert_eq!(store.refresh(&id, false)?.sequence, 1);
    Ok(())
}

#[test]
fn newer_index_is_left_untouched() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = rusqlite::Connection::open(dir.path().join("index.sqlite"))?;
    db.pragma_update(None, "user_version", 3)?;
    assert!(Store::open(dir.path()).is_err());
    let tables: i64 = db.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get(0))?;
    assert_eq!(tables, 0);
    Ok(())
}

#[test]
fn legacy_registrations_keep_their_id_and_background_observation() -> Result<()> {
    for version in [0, 1] {
        let d = tempfile::tempdir()?;
        let db = rusqlite::Connection::open(d.path().join("index.sqlite"))?;
        db.execute_batch(
            "CREATE TABLE folders(
            id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, root_key TEXT UNIQUE NOT NULL,
            status TEXT NOT NULL, seq INTEGER NOT NULL, generation INTEGER NOT NULL);
            INSERT INTO folders VALUES('existing','/notes','key','available',42,5);",
        )?;
        db.pragma_update(None, "user_version", version)?;
        let store = Store::open(d.path())?;
        let folder = store.lookup("existing")?;
        assert!(folder.persistent);
        assert_eq!(folder.sequence, 42);
        assert_eq!(
            db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))?,
            2
        );
    }
    Ok(())
}

#[test]
fn targeted_batch_leaves_unhinted_changes_for_the_next_sweep() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().canonicalize()?.join("notes");
    fs::create_dir_all(root.join("nested"))?;
    let a = root.join("a");
    let b = root.join("nested/a");
    let missed = root.join("missed");
    for file in [&a, &b, &missed] {
        fs::write(file, "old")?;
    }
    let mut store = Store::open(&d.path().join("state"))?;
    let id = store.register(&root)?.id;
    store.refresh(&id, false)?;
    fs::write(&a, "new a")?;
    fs::write(&b, "new b")?;
    fs::write(&missed, "offline")?;
    let paths = [a, b].into();
    assert_eq!(store.refresh_edits(&id, &paths)?.sequence, 2);
    let events = store.events(&id, 1)?;
    let changes = events["batches"][0]["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 2);
    assert!(
        changes
            .iter()
            .all(|c| c["type"] == "modified" && c["node"]["name"] == "a")
    );
    assert_ne!(changes[0]["node"]["id"], changes[1]["node"]["id"]);
    assert_eq!(store.refresh_edits(&id, &paths)?.sequence, 2);
    assert_eq!(store.refresh(&id, false)?.sequence, 3);
    let sweep = store.events(&id, 2)?;
    let changes = sweep["batches"][0]["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0]["node"]["name"], "missed");
    Ok(())
}

#[test]
fn stale_hint_cannot_claim_the_identity_of_a_moved_file() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().canonicalize()?.join("notes");
    fs::create_dir(&root)?;
    let file = root.join("draft");
    fs::write(&file, "original")?;
    let mut store = Store::open(&d.path().join("state"))?;
    let id = store.register(&root)?.id;
    store.refresh(&id, false)?;
    let original = store.snapshot(&id)?["nodes"][0]["id"].clone();
    fs::rename(&file, root.join("archive"))?;
    fs::write(&file, "unrelated")?;
    store.refresh_edits(&id, &[file].into())?;
    let snapshot = store.snapshot(&id)?;
    let nodes = snapshot["nodes"].as_array().unwrap();
    assert_eq!(nodes.len(), 2);
    assert_eq!(
        nodes.iter().find(|n| n["id"] == original).unwrap()["name"],
        "archive"
    );
    Ok(())
}

#[test]
fn ambiguous_batch_does_not_publish_partial_edits() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().canonicalize()?.join("notes");
    fs::create_dir(&root)?;
    let file = root.join("b");
    let a = root.join("a");
    fs::write(&a, "before")?;
    fs::write(&file, "old")?;
    let mut store = Store::open(&d.path().join("state"))?;
    let id = store.register(&root)?.id;
    store.refresh(&id, false)?;
    let original = store.snapshot(&id)?;
    fs::write(&a, "after")?;
    fs::hard_link(&file, root.join("duplicate"))?;
    let paths = [a, file].into();
    assert!(store.refresh_edits(&id, &paths).is_err());
    let failed = store.snapshot(&id)?;
    assert_eq!(failed["folder"]["status"], "incomplete");
    assert_eq!(failed["nodes"], original["nodes"]);
    assert_eq!(failed["folder"]["sequence"], 1);
    fs::remove_file(root.join("duplicate"))?;
    assert_eq!(store.refresh_edits(&id, &paths)?.sequence, 2);
    assert_eq!(store.snapshot(&id)?["nodes"].as_array().unwrap().len(), 2);
    Ok(())
}

#[test]
fn targeted_edit_checks_ancestor_identity_even_when_leaf_survives() -> Result<()> {
    let d = tempfile::tempdir()?;
    let root = d.path().canonicalize()?.join("notes");
    let parent = root.join("drafts");
    fs::create_dir_all(&parent)?;
    let file = parent.join("file");
    fs::write(&file, "text")?;
    let mut store = Store::open(&d.path().join("state"))?;
    let id = store.register(&root)?.id;
    store.refresh(&id, false)?;
    fs::rename(&parent, root.join("old"))?;
    fs::create_dir(&parent)?;
    fs::rename(root.join("old/file"), &file)?;
    store.refresh_edits(&id, &[file].into())?;
    let events = store.events(&id, 1)?;
    let changes = events["batches"][0]["changes"].as_array().unwrap();
    assert!(
        changes
            .iter()
            .any(|c| c["type"] == "moved" && c["node"]["name"] == "file")
    );
    assert_eq!(store.refresh(&id, false)?.sequence, 2);
    Ok(())
}
