use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Read},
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

#[test]
fn daemon_listens_and_reports_status() {
    let temp = tempfile::tempdir().unwrap();
    let state = temp.path().join("state");
    let bin = env!("CARGO_BIN_EXE_hubble-sync");
    let mut child = Command::new(bin)
        .arg("--state")
        .arg(&state)
        .arg("daemon")
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let endpoint = state.join(if cfg!(windows) { "ss.pipe" } else { "ss.sock" });
    let started = std::time::Instant::now();
    loop {
        if endpoint.exists() {
            break;
        }
        if let Some(status) = child.try_wait().unwrap() {
            let mut err = String::new();
            if let Some(mut stderr) = child.stderr.take() {
                let _ = stderr.read_to_string(&mut err);
            }
            panic!("daemon exited {status}: {err}");
        }
        if started.elapsed() > Duration::from_secs(8) {
            let _ = child.kill();
            panic!("daemon did not publish {}", endpoint.display());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let status = Command::new(bin)
        .arg("--state")
        .arg(&state)
        .arg("daemon-status")
        .output()
        .unwrap();
    let _ = child.kill();
    child.wait().unwrap();
    assert!(
        status.status.success(),
        "{}",
        String::from_utf8_lossy(&status.stderr)
    );
    let value: Value = serde_json::from_slice(&status.stdout).unwrap();
    assert_eq!(value["version"], 1);
}
