#![cfg(unix)]

use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader},
    process::{Command, Stdio},
    sync::mpsc,
    time::Duration,
};

#[test]
fn watch_emits_a_rename_and_replays_it() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("notes");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("draft"), "hello").unwrap();
    let cli = || {
        let mut c = Command::new(env!("CARGO_BIN_EXE_hubble"));
        c.arg("--state").arg(temp.path().join("state"));
        c
    };
    let added = cli().arg("add").arg(&root).output().unwrap();
    assert!(added.status.success());
    let mut child = cli()
        .arg("watch")
        .arg(&root)
        .args(["--interval", "1"])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let pipe = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(pipe).lines() {
            let msg: Value = serde_json::from_str(&line.unwrap()).unwrap();
            tx.send(msg).unwrap();
        }
    });
    let ready = rx.recv_timeout(Duration::from_secs(8));
    fs::rename(root.join("draft"), root.join("published")).unwrap();
    let message = rx.recv_timeout(Duration::from_secs(8));
    let _ = child.kill();
    child.wait().unwrap();
    reader.join().unwrap();
    assert_eq!(ready.unwrap()["type"], "status");
    let message = message.unwrap();
    assert_eq!(message["batches"][0]["changes"][0]["type"], "renamed");
    let replay = cli()
        .arg("events")
        .arg(&root)
        .args(["--after", "1"])
        .output()
        .unwrap();
    assert_eq!(
        message,
        serde_json::from_slice::<Value>(&replay.stdout).unwrap()
    );
}
