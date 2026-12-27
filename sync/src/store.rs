use crate::{
    identity::{Index, Node, changes, removed},
    scan,
};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    path::{Component, Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

pub const SCHEMA_VERSION: i64 = 2;
const RETAIN: i64 = 128;
#[derive(Clone, Serialize)]
pub struct Folder {
    pub id: String,
    pub path: PathBuf,
    pub status: String,
    pub persistent: bool,
    pub sequence: i64,
    #[serde(skip)]
    root: String,
    #[serde(skip)]
    generation: i64,
}

impl Folder {
    pub fn matches_root(&self, key: &str) -> bool {
        self.root == key
    }
}

pub struct Store {
    db: Connection,
    state: PathBuf,
}

fn folders(db: &Connection) -> Result<Vec<Folder>> {
    let mut stmt = db.prepare(
        "SELECT id,path,status,seq,root_key,generation,persistent FROM folders ORDER BY path",
    )?;
    Ok(stmt
        .query_map([], |r| {
            Ok(Folder {
                id: r.get(0)?,
                path: PathBuf::from(r.get::<_, String>(1)?),
                status: r.get(2)?,
                sequence: r.get(3)?,
                root: r.get(4)?,
                generation: r.get(5)?,
                persistent: r.get(6)?,
            })
        })?
        .collect::<Result<_, _>>()?)
}

fn load(db: &Connection, id: &str) -> Result<Index> {
    let mut stmt = db.prepare("SELECT data FROM nodes WHERE folder=?")?;
    let mut index = Index::new();
    for row in stmt.query_map([id], |r| r.get::<_, String>(0))? {
        let n: Node = serde_json::from_str(&row?)?;
        index.insert(n.id.clone(), n);
    }
    Ok(index)
}

fn find(db: &Connection, id: &str) -> Result<Folder> {
    folders(db)?
        .into_iter()
        .find(|f| f.id == id)
        .context("unknown Folder")
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(path)?;
        }
        #[cfg(not(unix))]
        {
            std::fs::create_dir_all(path)?;
        }
        let state = path.canonicalize()?;
        let mut db = Connection::open(state.join("index.sqlite"))?;
        db.busy_timeout(Duration::from_secs(5))?;
        // Alpha 1 and 2 used this schema without setting SQLite's user_version.
        let schema: i64 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
        ensure!(
            (0..=SCHEMA_VERSION).contains(&schema),
            "unsupported Hubble Sync index schema {schema}; expected {SCHEMA_VERSION}"
        );
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
          PRAGMA foreign_keys=ON;
          CREATE TABLE IF NOT EXISTS folders(
            id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, root_key TEXT UNIQUE NOT NULL,
            status TEXT NOT NULL DEFAULT 'initializing', seq INTEGER NOT NULL DEFAULT 0,
            generation INTEGER NOT NULL DEFAULT 0);
          CREATE TABLE IF NOT EXISTS nodes(
            folder TEXT REFERENCES folders(id) ON DELETE CASCADE, id TEXT, data TEXT NOT NULL,
            PRIMARY KEY(folder,id));
          CREATE INDEX IF NOT EXISTS node_slot ON nodes(
            folder,json_extract(data,'$.parent_id'),json_extract(data,'$.entry.name'));
          CREATE TABLE IF NOT EXISTS events(
            folder TEXT REFERENCES folders(id) ON DELETE CASCADE, seq INTEGER, data TEXT NOT NULL,
            PRIMARY KEY(folder,seq));",
        )?;
        if schema < SCHEMA_VERSION {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let version: i64 = tx.pragma_query_value(None, "user_version", |r| r.get(0))?;
            if version < SCHEMA_VERSION {
                // Earlier registrations never distinguished CLI and SDK owners.
                tx.execute_batch("ALTER TABLE folders ADD COLUMN persistent INTEGER NOT NULL DEFAULT 1 CHECK(persistent IN (0,1))")?;
                tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
            }
            tx.commit()?;
        }
        Ok(Self { db, state })
    }
    pub fn list(&self) -> Result<Vec<Folder>> {
        folders(&self.db)
    }
    pub fn lookup(&self, name: &str) -> Result<Folder> {
        let all = self.list()?;
        if let Some(f) = all.iter().find(|f| f.id == name) {
            return Ok(f.clone());
        }
        let p = std::path::absolute(name)?;
        // Prefer the registered location even if its last component has
        // been removed or replaced with a link to another registration.
        let location = p
            .parent()
            .and_then(|d| d.canonicalize().ok())
            .zip(p.file_name())
            .map(|(d, n)| d.join(n));
        if let Some(f) = all
            .iter()
            .find(|f| f.path == p || Some(&f.path) == location.as_ref())
        {
            return Ok(f.clone());
        }
        let canonical = p.canonicalize().ok();
        all.into_iter()
            .find(|f| f.path == p || Some(&f.path) == canonical.as_ref())
            .context("unknown Folder; use 'add' first")
    }
    pub fn register(&self, path: &Path) -> Result<Folder> {
        self.open_folder(path, true)
    }

    pub fn open_folder(&self, path: &Path, persistent: bool) -> Result<Folder> {
        let p = path.canonicalize()?;
        ensure!(
            !self.state.starts_with(&p) && !p.starts_with(&self.state),
            "Folder and index directory must be separate"
        );
        let key = scan::root_key(&p)?;
        let id = Uuid::new_v4().to_string();
        self.db.execute(
            "INSERT OR IGNORE INTO folders(id,path,root_key,persistent) VALUES(?,?,?,?)
             ON CONFLICT(path) DO UPDATE SET persistent=1 WHERE excluded.persistent=1 AND folders.persistent=0",
            params![id, p.to_str().context("expected UTF-8 path")?, key, persistent],
        )?;
        let f = self
            .list()?
            .into_iter()
            .find(|f| f.path == p)
            .context("root already registered elsewhere; relocation unsupported")?;
        Ok(f)
    }
    pub fn forget(&self, id: &str) -> Result<()> {
        self.db.execute("DELETE FROM folders WHERE id=?", [id])?;
        Ok(())
    }

    pub fn snapshot(&self, id: &str) -> Result<Value> {
        let tx = self.db.unchecked_transaction()?;
        let f = find(&tx, id)?;
        let nodes: Vec<_> = load(&tx, id)?.values().map(Node::public).collect();
        Ok(json!({"folder":f,"nodes":nodes}))
    }

    pub fn events(&self, id: &str, after: i64) -> Result<Value> {
        let tx = self.db.unchecked_transaction()?;
        let f = find(&tx, id)?;
        ensure!((0..=f.sequence).contains(&after), "invalid sequence");
        if after < f.sequence - RETAIN {
            return Ok(json!({"folder":f,"type":"resyncRequired"}));
        }
        let mut stmt =
            tx.prepare("SELECT seq,data FROM events WHERE folder=? AND seq>? ORDER BY seq")?;
        let mut batches = vec![];
        let mut rows = stmt.query(params![id, after])?;
        while let Some(row) = rows.next()? {
            let changes: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
            batches.push(json!({"sequence":row.get::<_,i64>(0)?,"changes":changes}));
        }
        Ok(json!({"folder":f,"type":"events","batches":batches}))
    }

    /// Resolve only the hinted paths in one SQLite snapshot. Unknown names,
    /// interrupted reads and structural changes invalidate the *whole* patch.
    pub fn refresh_edits(&mut self, id: &str, paths: &BTreeSet<PathBuf>) -> Result<Folder> {
        let Ok((f, chains)) = self.edit_targets(id, paths) else {
            return self.refresh(id, false);
        };
        let Ok(new) = scan::edits(&f.path, &f.root, &chains) else {
            return self.refresh(id, false);
        };
        let old: Index = chains
            .into_iter()
            .filter_map(|mut chain| chain.pop())
            .map(|node| (node.id.clone(), node))
            .collect();
        ensure!(old.keys().eq(new.keys()), "edit patch changed membership");
        self.commit(f, &old, Ok(new))
    }

    fn edit_targets(
        &self,
        id: &str,
        paths: &BTreeSet<PathBuf>,
    ) -> Result<(Folder, Vec<Vec<Node>>)> {
        let tx = self.db.unchecked_transaction()?;
        let f = find(&tx, id)?;
        ensure!(
            f.status == "available" && !paths.is_empty(),
            "full scan required"
        );
        let mut lookup = tx.prepare(
            "SELECT data FROM nodes WHERE folder=? AND json_extract(data,'$.parent_id') IS ?
             AND json_extract(data,'$.entry.name')=?",
        )?;
        let mut chains = Vec::new();
        for path in paths {
            let mut chain: Vec<Node> = Vec::new();
            for part in path.strip_prefix(&f.path)?.components() {
                let Component::Normal(name) = part else {
                    anyhow::bail!("invalid path")
                };
                let parent = chain.last().map(|n| n.id.as_str());
                let name = name.to_str().context("expected UTF-8 path")?;
                let data: String = lookup.query_row(params![id, parent, name], |row| row.get(0))?;
                let node: Node = serde_json::from_str(&data)?;
                ensure!(
                    node.entry.name == name && node.parent_id.as_deref() == parent,
                    "invalid slot"
                );
                chain.push(node);
            }
            ensure!(!chain.is_empty(), "root hint");
            chains.push(chain);
        }
        Ok((f, chains))
    }

    /// Scan outside the write transaction. A generation check prevents an
    /// older CLI process from overwriting a newer scan or a pause.
    pub fn refresh(&mut self, id: &str, resume: bool) -> Result<Folder> {
        let tx = self.db.transaction()?;
        let f = find(&tx, id)?;
        if f.status == "mismatch" && !resume {
            return Ok(f);
        }
        let old = load(&tx, id)?;
        tx.commit()?;
        let result = scan::confirm(
            &old,
            || scan::observe(&f.path, &f.root, &old),
            Duration::from_millis(250),
        );
        self.commit(f, &old, result)
    }

    // For an edit patch both maps contain exactly the same logical IDs.
    // Unrelated rows are absent from both sides of the diff.
    fn commit(&mut self, mut f: Folder, old: &Index, result: Result<Index>) -> Result<Folder> {
        let id = f.id.as_str();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure!(
            find(&tx, id)?.generation == f.generation,
            "another observer committed; retry"
        );
        let mut error = None;
        let root = scan::root_key(&f.path);
        f.status = match root {
            Ok(k) if k != f.root => "mismatch",
            Err(_) if f.status == "mismatch" => "mismatch",
            Err(_) if f.path.symlink_metadata().is_ok_and(|m| !m.is_dir()) => "mismatch",
            Err(_) => "unavailable",
            Ok(_) => match result {
                Err(e) => {
                    error = Some(e);
                    if f.status == "mismatch" {
                        "mismatch"
                    } else {
                        "incomplete"
                    }
                }
                Ok(new) => {
                    let batch = changes(old, &new);
                    for uid in removed(old, &new) {
                        tx.execute(
                            "DELETE FROM nodes WHERE folder=? AND id=?",
                            params![id, uid],
                        )?;
                    }
                    {
                        let mut put = tx.prepare(
                            "INSERT OR REPLACE INTO nodes(folder,id,data) VALUES(?,?,?)",
                        )?;
                        for (uid, n) in &new {
                            if old.get(uid) != Some(n) {
                                put.execute(params![id, uid, serde_json::to_string(n)?])?;
                            }
                        }
                    }
                    if !batch.is_empty() {
                        f.sequence += 1;
                        tx.execute(
                            "INSERT INTO events(folder,seq,data) VALUES(?,?,?)",
                            params![id, f.sequence, serde_json::to_string(&batch)?],
                        )?;
                        tx.execute(
                            "DELETE FROM events WHERE folder=? AND seq<=?",
                            params![id, f.sequence - RETAIN],
                        )?;
                    }
                    "available"
                }
            },
        }
        .to_owned();
        if f.status == "available" {
            ensure!(
                scan::root_key(&f.path)? == f.root,
                "root changed before commit"
            );
        }
        tx.execute(
            "UPDATE folders SET seq=?,status=?,generation=generation+1 WHERE id=?",
            params![f.sequence, f.status, id],
        )?;
        tx.commit()?;
        if let Some(e) = error {
            return Err(e);
        }
        Ok(f)
    }
}
