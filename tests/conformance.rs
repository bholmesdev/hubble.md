use serde::Deserialize;
use simple_sync::identity::{Entry, Index, Node, resolve};
use std::collections::BTreeSet;

#[derive(Deserialize)]
struct Example {
    before: Vec<Row>,
    after: Vec<Row>,
}
#[derive(Deserialize)]
struct Row {
    node: Physical,
    id: u64,
}
#[derive(Deserialize)]
struct Physical {
    key: u64,
    parent: u64,
    name: String,
    kind: String,
    bytes: u64,
}

impl Physical {
    fn entry(&self) -> Entry {
        Entry {
            key: self.key.to_string(),
            parent: if self.parent == 0 {
                String::new()
            } else {
                self.parent.to_string()
            },
            name: self.name.clone(),
            directory: self.kind == "dir",
            size: 0,
            stamp: String::new(),
            digest: (self.kind == "file").then(|| self.bytes.to_string()),
        }
    }
}

#[test]
#[ignore = "run ./check --rust to supply TLC examples"]
fn matches_identity_model() {
    let output = std::fs::read_to_string(std::env::var("TLC_EXAMPLES").unwrap()).unwrap();
    let mut checked = 0;
    for line in output.lines().filter(|s| s.starts_with("\"{")) {
        let data: String = serde_json::from_str(line).unwrap();
        let case: Example = serde_json::from_str(&data).unwrap();
        let old: Index = case
            .before
            .iter()
            .map(|r| {
                let id = r.id.to_string();
                let parent_id = case
                    .before
                    .iter()
                    .find(|p| p.node.key == r.node.parent)
                    .map(|p| p.id.to_string());
                (
                    id.clone(),
                    Node {
                        id,
                        parent_id,
                        entry: r.node.entry(),
                    },
                )
            })
            .collect();
        let actual = resolve(
            &old,
            case.after
                .iter()
                .map(|r| (r.node.key.to_string(), r.node.entry()))
                .collect(),
        )
        .unwrap();
        let mut fresh = BTreeSet::new();
        assert_eq!(actual.len(), case.after.len());
        for r in case.after {
            let n = actual
                .values()
                .find(|n| n.entry.key == r.node.key.to_string())
                .unwrap();
            if old.contains_key(&r.id.to_string()) {
                assert_eq!(n.id, r.id.to_string(), "{data}");
            } else {
                assert!(!old.contains_key(&n.id) && fresh.insert(&n.id), "{data}");
            }
            assert_eq!(
                n.parent_id.as_ref().map(|p| &actual[p].entry.key),
                (!n.entry.parent.is_empty()).then_some(&n.entry.parent),
                "{data}"
            );
        }
        checked += 1;
    }
    assert!(checked > 500, "missing examples: {checked}");
    println!("Checked {checked} TLC identity examples against Rust");
}
