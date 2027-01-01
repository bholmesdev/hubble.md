use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

/// Native keys live on a single device. The empty parent represents the root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub key: String,
    pub parent: String,
    pub name: String,
    pub directory: bool,
    pub size: u64,
    pub stamp: String,
    pub digest: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Node {
    pub id: String,
    pub parent_id: Option<String>,
    pub entry: Entry,
}

pub type Index = BTreeMap<String, Node>; // logical ID -> node
pub type Sample = BTreeMap<String, Entry>; // native key -> entry

impl Node {
    pub fn public(&self) -> serde_json::Value {
        serde_json::json!({
            "id":self.id, "parentId":self.parent_id, "name":self.entry.name,
            "kind": if self.entry.directory {"directory"} else {"file"},
            "size":self.entry.size, "digest":self.entry.digest
        })
    }
}

/// NTFS treats names that differ only by case as the same slot. Unix keeps
/// the exact bytes so `A` and `a` remain distinct files.
fn slot_name(name: &str) -> String {
    #[cfg(windows)]
    {
        name.to_uppercase()
    }
    #[cfg(not(windows))]
    {
        name.to_owned()
    }
}

fn slot(parent: &str, name: &str) -> (String, String) {
    (parent.to_owned(), slot_name(name))
}

/// Identity.Predecessor reserves every surviving key before assigning a
/// vacated slot to an atomic save. Equal file contents alone prove nothing.
pub fn resolve(old: &Index, sample: Sample) -> Result<Index> {
    let mut ids = BTreeMap::new();
    let mut vacant = BTreeMap::new();
    for (id, node) in old {
        let e = &node.entry;
        if sample.contains_key(&e.key) {
            ids.insert(e.key.clone(), id.clone());
        } else if !e.directory {
            vacant.insert(slot(&e.parent, &e.name), id);
        }
    }
    let mut slots = BTreeSet::new();
    for e in sample.values() {
        ensure!(
            slots.insert(slot(&e.parent, &e.name)),
            "duplicate directory entry"
        );
        ids.entry(e.key.clone()).or_insert_with(|| {
            if !e.directory
                && let Some(id) = vacant.get(&slot(&e.parent, &e.name))
            {
                return (*id).clone();
            }
            Uuid::new_v4().to_string()
        });
    }
    let mut result = Index::new();
    for (key, entry) in sample {
        let parent_id = if entry.parent.is_empty() {
            None
        } else {
            Some(
                ids.get(&entry.parent)
                    .ok_or_else(|| anyhow::anyhow!("missing parent"))?
                    .clone(),
            )
        };
        let id = ids[&key].clone();
        ensure!(
            result
                .insert(
                    id.clone(),
                    Node {
                        id,
                        parent_id,
                        entry
                    }
                )
                .is_none(),
            "duplicate logical ID"
        );
    }
    Ok(result)
}

pub fn removed(old: &Index, new: &Index) -> BTreeSet<String> {
    old.keys()
        .filter(|id| !new.contains_key(*id))
        .cloned()
        .collect()
}

/// All changes in a batch apply together, including both halves of a swap.
pub fn changes(old: &Index, new: &Index) -> Vec<serde_json::Value> {
    let mut batch = vec![];
    for id in removed(old, new) {
        batch.push(serde_json::json!({"type":"deleted","id":id}));
    }
    for (id, node) in new {
        let action = match old.get(id) {
            None => "created",
            Some(prev) if prev.parent_id != node.parent_id => "moved",
            Some(prev) if prev.entry.name != node.entry.name => "renamed",
            Some(prev)
                if prev.entry.digest != node.entry.digest
                    || (!node.entry.directory
                        && node.entry.digest.is_none()
                        && prev.entry != node.entry) =>
            {
                "modified"
            }
            _ => continue,
        };
        batch.push(serde_json::json!({"type":action,"node":node.public()}));
    }
    batch
}
