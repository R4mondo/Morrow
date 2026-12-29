// file system access for the vault, every path is checked to stay inside the chosen folder
use crate::paths::{self, millis, normalize};
use rayon::prelude::*;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

const MAX_FILES: usize = 200_000;
const MAX_DEPTH: usize = 64;
const MAX_TEXT_BYTES: u64 = 32 * 1024 * 1024;
// a vault's name, long enough for any real one
const MAX_NAME: usize = 80;
pub const MAX_FILE_BYTES: u64 = 1024 * 1024 * 1024;
const TEMP_MARK: &str = ".morrow-tmp-";

struct Open {
    root: PathBuf,
    real_root: PathBuf,
    _watcher: Option<notify::RecommendedWatcher>,
}

static OPEN: Mutex<Option<Open>> = Mutex::new(None);
// one-shot slot for the folder the person just picked in the native folder
// dialog (or that the app itself just created for them). vault_select,
// vault_copy_into and vault_prepare_copy only accept a path that is in this
// slot (or, for select, already in the recent list), so script running in
// the webview cannot redirect the vault root to an arbitrary directory such
// as ~/Library or ~/.ssh by invoking the command with a made-up path. The
// slot is cleared when a select succeeds and replaced when a copy lands.
static PENDING_CHOOSE: Mutex<Option<PathBuf>> = Mutex::new(None);

/// records the outcome of the native folder dialog; cancelling clears any
/// previously armed path
pub fn note_choose(path: Option<PathBuf>) {
    if let Ok(mut slot) = PENDING_CHOOSE.lock() {
        *slot = path.map(|path| normalize(&path));
    }
}

fn clear_slot() {
    if let Ok(mut slot) = PENDING_CHOOSE.lock() {
        *slot = None;
    }
}

fn path_eq(a: &Path, b: &Path) -> bool {
    normalize(a) == normalize(b)
}

fn authorized_by_slot(resolved: &Path) -> bool {
    PENDING_CHOOSE
        .lock()
        .map(|slot| slot.as_deref().is_some_and(|path| path_eq(path, resolved)))
        .unwrap_or(false)
}

// a select is allowed for the folder just picked, or one already in the
// recent list (which can only have got there through this same gate)
fn select_authorized(resolved: &Path, recent: &[(String, f64)]) -> bool {
    authorized_by_slot(resolved)
        || recent
            .iter()
            .any(|(path, _)| path_eq(Path::new(path), resolved))
}
// size, modified time and hash of each file, so an unchanged file is not read again
type HashCache = HashMap<PathBuf, (u64, f64, String)>;
static HASHES: Mutex<Option<HashCache>> = Mutex::new(None);

pub type Result<T> = std::result::Result<T, String>;

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn list_file() -> PathBuf {
    paths::data_dir().join("vaults.json")
}

#[derive(Default)]
struct VaultList {
    current: Option<String>,
    recent: Vec<(String, f64)>,
}

fn read_list() -> VaultList {
    let Some(raw) = paths::read_json(&list_file()) else {
        return VaultList::default();
    };
    let current = raw["current"]
        .as_str()
        .filter(|path| Path::new(path).is_absolute())
        .map(String::from);
    let recent = raw["recent"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let path = item["path"].as_str()?;
                    Path::new(path)
                        .is_absolute()
                        .then(|| (path.to_string(), item["openedAt"].as_f64().unwrap_or(0.0)))
                })
                .take(20)
                .collect()
        })
        .unwrap_or_default();
    VaultList { current, recent }
}

fn write_list(list: &VaultList) -> Result<()> {
    let recent: Vec<Value> = list
        .recent
        .iter()
        .map(|(path, at)| json!({ "path": path, "openedAt": at }))
        .collect();
    let body = serde_json::to_vec_pretty(&json!({ "current": list.current, "recent": recent }))
        .map_err(err)?;
    paths::write_atomic_plain(&list_file(), &body).map_err(err)
}

fn is_dir(path: &Path) -> bool {
    fs::metadata(path)
        .map(|info| info.is_dir())
        .unwrap_or(false)
}

fn exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

fn base_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

// the name a vault was given, kept in the vault so it travels with it, or else its folder's name. a folder
// called "vault" in every project would otherwise show the same name for each
fn display_name(root: &Path) -> String {
    paths::read_json(&root.join(".morrow").join("vault.json"))
        .and_then(|raw| {
            raw["name"]
                .as_str()
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(String::from)
        })
        .unwrap_or_else(|| base_name(root))
}

pub fn state() -> Value {
    let list = read_list();
    let recent: Vec<Value> = list
        .recent
        .iter()
        .map(|(path, _)| {
            json!({ "path": path, "name": display_name(Path::new(path)), "exists": is_dir(Path::new(path)) })
        })
        .collect();
    let current = list.current.filter(|path| is_dir(Path::new(path)));
    json!({ "current": current, "recent": recent })
}

pub fn select(dir: &str) -> Value {
    let path = Path::new(dir);
    if !path.is_absolute() {
        return json!({ "ok": false, "error": "Choose a folder." });
    }
    let resolved = normalize(path);
    if !is_dir(&resolved) {
        return json!({ "ok": false, "error": "That folder does not exist any more." });
    }
    if resolved.parent().is_none() || resolved == paths::home_dir() {
        return json!({
            "ok": false,
            "error": "Choose a folder of its own for your notes, not your whole drive or home folder."
        });
    }
    let mut list = read_list();
    if !select_authorized(&resolved, &list.recent) {
        return json!({
            "ok": false,
            "error": "Choose the folder in the folder picker first."
        });
    }
    let text = resolved.to_string_lossy().into_owned();
    list.current = Some(text.clone());
    list.recent.retain(|(path, _)| *path != text);
    list.recent.insert(0, (text, paths::now_ms() as f64));
    list.recent.truncate(20);
    match write_list(&list) {
        Ok(()) => {
            // one-shot: a successful select spends the dialog slot, so the
            // picked path cannot be replayed into a later copy or select
            clear_slot();
            json!({ "ok": true })
        }
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

// the vaults in the order they were dragged into in settings, any left out keep their place after them
pub fn reorder(order: &[String]) -> Result<()> {
    let mut list = read_list();
    list.recent.sort_by_key(|(path, _)| {
        order
            .iter()
            .position(|item| item == path)
            .unwrap_or(usize::MAX)
    });
    write_list(&list)
}

pub fn forget(dir: &str) -> Result<()> {
    let mut list = read_list();
    list.recent.retain(|(path, _)| path != dir);
    if list.current.as_deref() == Some(dir) {
        list.current = None;
    }
    write_list(&list)
}

pub fn create_default() -> Result<String> {
    create_default_in(&paths::documents_dir())
}

// a new vault named Morrow, or Morrow 2 and so on when that is taken, in the given folder
pub fn create_default_in(documents: &Path) -> Result<String> {
    let mut candidate = documents.join("Morrow");
    let mut n = 2;
    while exists(&candidate) {
        candidate = documents.join(format!("Morrow {n}"));
        n += 1;
    }
    fs::create_dir_all(&candidate).map_err(err)?;
    Ok(candidate.to_string_lossy().into_owned())
}

pub fn chooser_start(start: Option<String>) -> PathBuf {
    start
        .map(PathBuf::from)
        .filter(|path| path.is_absolute() && is_dir(path))
        .unwrap_or_else(paths::documents_dir)
}

// S4+C4: a vault copied into a cloud folder must not carry the
// plain text history package, the trash, the disclosure log or
// other per-computer bookkeeping with it — the cloud app would
// upload every kept old version, deleted page and disclosure line
// wholesale. They stay on this computer; the copy starts fresh
// there. What does copy (pages, attachments, registry) uploads as
// plain files, which the copy confirmation says out loud.
fn copy_excluded(relative: &Path) -> bool {
    [
        ".trash",
        ".morrow/deleted",
        ".morrow/history",
        ".morrow/whoop-revisions.json",
        ".morrow/whoop-disclosure.jsonl",
        ".morrow/whoop-disclosure-anchor.json",
        ".morrow/recent.json",
        ".morrow/calendars.json",
        ".morrow/favorites.json",
    ]
    .iter()
    .any(|excluded| relative == Path::new(excluded))
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    copy_tree_at(from, to, Path::new(""))
}

fn copy_tree_at(from: &Path, to: &Path, relative: &Path) -> std::io::Result<()> {
    fs::create_dir(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let child = relative.join(entry.file_name());
        if copy_excluded(&child) {
            continue;
        }
        let target = to.join(entry.file_name());
        if kind.is_symlink() {
            let link = fs::read_link(entry.path())?;
            #[cfg(unix)]
            std::os::unix::fs::symlink(link, &target)?;
            #[cfg(windows)]
            {
                let _ = link;
            }
        } else if kind.is_dir() {
            copy_tree_at(&entry.path(), &target, &child)?;
        } else {
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

// copies the open vault into another folder such as a cloud app's, and returns the copy.
// history, trash and the disclosure log stay behind (copy_excluded)
pub fn copy_into(parent: &str) -> Value {
    let Some(root) = current() else {
        return json!({ "ok": false, "error": "No vault is open." });
    };
    let into = Path::new(parent);
    if !into.is_absolute() || !is_dir(into) {
        return json!({ "ok": false, "error": "That folder does not exist." });
    }
    let into = normalize(into);
    if !authorized_by_slot(&into) {
        return json!({
            "ok": false,
            "error": "Choose the destination folder in the folder picker first."
        });
    }
    if paths::is_inside(&into, &root) {
        return json!({ "ok": false, "error": "Choose a folder outside this vault." });
    }
    let name = base_name(&root);
    let mut target = into.join(&name);
    let mut n = 2;
    while exists(&target) {
        target = into.join(format!("{name} {n}"));
        n += 1;
    }
    if let Err(error) = copy_tree(&root, &target) {
        let _ = fs::remove_dir_all(&target);
        return json!({ "ok": false, "error": format!("The vault could not be copied: {error}") });
    }
    // the copy is opened next (select on the new folder, which the person
    // never picked directly): arm the slot with the folder just made inside
    // the picked destination, replacing the destination itself
    note_choose(Some(target.clone()));
    json!({ "ok": true, "path": target.to_string_lossy() })
}

pub fn current() -> Option<PathBuf> {
    OPEN.lock().ok()?.as_ref().map(|open| open.root.clone())
}

fn roots() -> Result<(PathBuf, PathBuf)> {
    let guard = OPEN.lock().map_err(err)?;
    let open = guard.as_ref().ok_or("No vault is open.")?;
    Ok((open.root.clone(), open.real_root.clone()))
}

pub fn open(dir: &str, on_changes: impl Fn(Vec<Value>) + Send + 'static) -> Result<()> {
    close();
    let root = normalize(Path::new(dir));
    let real_root = dunce::canonicalize(&root).map_err(err)?;
    let watcher = start_watching(&root, on_changes);
    *OPEN.lock().map_err(err)? = Some(Open {
        root,
        real_root,
        _watcher: watcher,
    });
    Ok(())
}

pub fn close() {
    if let Ok(mut open) = OPEN.lock() {
        *open = None;
    }
}

// a vault relative path to an absolute one, refusing anything that would leave the vault
pub fn resolve(relative: &str) -> Result<PathBuf> {
    let (root, _) = roots()?;
    resolve_in(&root, relative)
}

fn resolve_in(root: &Path, relative: &str) -> Result<PathBuf> {
    if relative.is_empty()
        || relative.len() > 4096
        || relative.contains('\0')
        || relative.contains('\\')
    {
        return Err("Invalid path.".into());
    }
    let candidate = Path::new(relative);
    if candidate.is_absolute() || candidate.has_root() || relative.starts_with('/') {
        return Err("Invalid path.".into());
    }
    let absolute = normalize(&root.join(candidate));
    if absolute != root && !absolute.starts_with(root) {
        return Err("That path is outside the vault.".into());
    }
    Ok(absolute)
}

// writes must not follow a link out of the vault: the nearest existing
// ancestor of the target's parent, canonicalised, must stay inside
fn check_real(absolute: &Path) -> Result<()> {
    let (_, real_root) = roots()?;
    let mut dir = absolute.parent().map(Path::to_path_buf).unwrap_or_default();
    while !exists(&dir) {
        match dir.parent() {
            Some(parent) => dir = parent.to_path_buf(),
            None => break,
        }
    }
    let real = dunce::canonicalize(&dir).map_err(err)?;
    if real != real_root && !real.starts_with(&real_root) {
        return Err("That path is outside the vault.".into());
    }
    Ok(())
}

// the path itself, canonicalised, must stay inside the vault: for reads
// and directory removal, where following a final-component link is the
// escape (check_real only vets the parent chain)
fn check_real_self(absolute: &Path) -> Result<PathBuf> {
    let (_, real_root) = roots()?;
    let real = dunce::canonicalize(absolute).map_err(err)?;
    if real != real_root && !real.starts_with(&real_root) {
        return Err("That path is outside the vault.".into());
    }
    Ok(real)
}

// a write target whose final component is a link is refused outright,
// wherever it points: check_real only vets the parent chain, so reading
// the current contents for a conflict check would follow the link and
// hand back a file outside the vault, and the atomic rename would
// silently replace the link itself. a target that does not exist yet is
// fine (its parent chain was already vetted); an existing real file must
// canonicalise inside the vault, as for reads
fn check_write_target(absolute: &Path) -> Result<()> {
    match fs::symlink_metadata(absolute) {
        Ok(info) if info.file_type().is_symlink() => {
            Err("That path is outside the vault.".into())
        }
        // a hard link canonicalises inside the vault while sharing an
        // inode outside it; the conflict read would hand back outside
        // contents. multi-link files are refused as write targets
        #[cfg(unix)]
        Ok(info) if {
            use std::os::unix::fs::MetadataExt;
            info.is_file() && info.nlink() > 1
        } =>
        {
            Err("That path is outside the vault.".into())
        }
        Ok(_) => check_real_self(absolute).map(|_| ()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(err(error)),
    }
}

fn to_relative(root: &Path, absolute: &Path) -> String {
    absolute
        .strip_prefix(root)
        .map(|rest| {
            rest.components()
                .map(|part| part.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default()
}

// wave24: the temp name a page is stepped aside to mid-swap,
// `.morrow-move-<n>-<first 8 of the page id>` (plus .md/.canvas).
// A crash strands a real page there; scans must descend and show it
// (load renames it back on the next save), not hide it for good.
fn is_stranded_move_segment(part: &str) -> bool {
    let Some(rest) = part.strip_prefix(".morrow-move-") else {
        return false;
    };
    let Some((counter, tail)) = rest.split_once('-') else {
        return false;
    };
    if counter.is_empty() || !counter.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let lower = tail.to_ascii_lowercase();
    let id = if lower.ends_with(".md") {
        &tail[..tail.len() - 3]
    } else if lower.ends_with(".canvas") {
        &tail[..tail.len() - 7]
    } else {
        tail
    };
    !id.is_empty()
        && id.len() <= 8
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn has_stranded_move_segment(relative: &str) -> bool {
    relative.split('/').any(is_stranded_move_segment)
}

fn is_hidden(relative: &str) -> bool {
    relative.split('/').enumerate().any(|(index, part)| {
        part.starts_with('.')
            && !(index == 0 && part == ".trash")
            && !is_stranded_move_segment(part)
    })
}

fn is_page(relative: &str) -> bool {
    let lower = relative.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".canvas")
}

fn birth(info: &fs::Metadata) -> f64 {
    let created = millis(info.created());
    if created > 0.0 {
        created
    } else {
        millis(info.modified())
    }
}

pub fn scan() -> Result<Value> {
    let (root, _) = roots()?;
    let mut pages: Vec<(PathBuf, String)> = Vec::new();
    let mut folders: Vec<Value> = Vec::new();
    let mut others: Vec<String> = Vec::new();
    let mut symlinks: Vec<String> = Vec::new();
    let mut truncated = false;
    let mut count = 0usize;
    let mut stack = vec![(root.clone(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        if depth > MAX_DEPTH || count > MAX_FILES {
            truncated = true;
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            count += 1;
            if count > MAX_FILES {
                truncated = true;
                break;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let absolute = entry.path();
            let relative = to_relative(&root, &absolute);
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_symlink() {
                // wave23: a page-shaped link is reported, not vanished
                if is_page(&relative) && !is_hidden(&relative) {
                    symlinks.push(relative);
                }
                continue;
            }
            if name.contains(TEMP_MARK) || is_hidden(&relative) {
                continue;
            }
            if kind.is_dir() {
                let mtime = fs::metadata(&absolute)
                    .map(|info| millis(info.modified()))
                    .unwrap_or(0.0);
                let empty = fs::read_dir(&absolute)
                    .map(|mut items| items.next().is_none())
                    .unwrap_or(false);
                folders.push(json!({ "path": relative, "mtime": mtime, "empty": empty }));
                stack.push((absolute, depth + 1));
            } else if kind.is_file() {
                if is_page(&relative) {
                    pages.push((absolute, relative));
                } else {
                    others.push(relative);
                }
            }
        }
    }
    // pages are read many at a time, which is far quicker than one by one on every kind of disk
    let read: Vec<std::result::Result<Value, String>> = pages
        .into_par_iter()
        .filter_map(|(absolute, relative)| {
            let Ok(info) = fs::metadata(&absolute) else {
                return Some(Err(relative));
            };
            if info.len() > MAX_TEXT_BYTES {
                return Some(Err(relative));
            }
            let bytes = fs::read(&absolute).ok()?;
            // wave23: non-UTF-8 bytes are marked so the page opens read
            // only instead of being lossy-read and overwritten
            let invalid_utf8 = std::str::from_utf8(&bytes).is_err();
            Some(Ok(json!({
                "path": relative,
                "text": String::from_utf8_lossy(&bytes),
                "invalidUtf8": invalid_utf8,
                "mtime": millis(info.modified()),
                "birthtime": birth(&info),
            })))
        })
        .collect();
    let mut files = Vec::with_capacity(read.len());
    for item in read {
        match item {
            Ok(file) => files.push(file),
            Err(relative) => others.push(relative),
        }
    }
    let morrow_linked = fs::symlink_metadata(root.join(".morrow"))
        .map(|info| info.file_type().is_symlink())
        .unwrap_or(false);
    let json_at = |relative: &str| {
        if morrow_linked {
            Value::Null
        } else {
            paths::read_json(&root.join(relative)).unwrap_or(Value::Null)
        }
    };
    Ok(json!({
        "files": files,
        "folders": folders,
        "others": others,
        "registry": json_at(".morrow/workspace.json"),
        "recent": json_at(".morrow/recent.json"),
        "truncated": truncated,
        "symlinks": symlinks,
    }))
}

// the lossy text plus whether the bytes were valid UTF-8 at all:
// wave24, a lossy rendering must never pass an expect check or be
// handed back as the file's text, or the next write overwrites the
// original bytes with U+FFFD
fn read_text_or_none(absolute: &Path) -> Result<(Option<String>, bool)> {
    match fs::read(absolute) {
        Ok(bytes) => {
            let invalid_utf8 = std::str::from_utf8(&bytes).is_err();
            Ok((Some(String::from_utf8_lossy(&bytes).into_owned()), invalid_utf8))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok((None, false)),
        Err(error) => Err(err(error)),
    }
}

fn random_hex(len: usize) -> String {
    use rand::Rng;
    let mut rng = rand::thread_rng();
    (0..len)
        .map(|_| format!("{:x}", rng.gen_range(0..16)))
        .collect()
}

// writes beside the target first, so a crash never leaves half a file
fn write_atomic(absolute: &Path, data: &[u8]) -> Result<()> {
    check_real(absolute)?;
    check_write_target(absolute)?;
    let parent = absolute.parent().ok_or("Invalid path.")?;
    fs::create_dir_all(parent).map_err(err)?;
    let temp = parent.join(format!("{TEMP_MARK}{}", random_hex(12)));
    fs::write(&temp, data).map_err(err)?;
    fs::rename(&temp, absolute).map_err(|error| {
        let _ = fs::remove_file(&temp);
        err(error)
    })
}

fn some<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum VaultOp {
    Write {
        path: String,
        text: String,
        // missing means write whatever is there, null means only when there is no file yet
        #[serde(default, deserialize_with = "some")]
        expect: Option<Option<String>>,
    },
    Rename {
        from: String,
        to: String,
        #[serde(default)]
        optional: bool,
    },
    Remove {
        path: String,
    },
    Rmdir {
        path: String,
    },
    Delete {
        path: String,
    },
}

fn failed(code: &str, message: impl Into<String>) -> Value {
    json!({ "ok": false, "code": code, "message": message.into() })
}

fn apply_one(op: VaultOp) -> Result<Value> {
    match op {
        VaultOp::Write { path, text, expect } => {
            let absolute = resolve(&path)?;
            check_real(&absolute)?;
            // before the conflict read below, which would follow a
            // final-component link out of the vault into `current`
            check_write_target(&absolute)?;
            if let Some(expect) = expect {
                let (current, invalid_utf8) = read_text_or_none(&absolute)?;
                // invalid bytes can lossy-render to exactly `expect`;
                // that is still a conflict, never a licence to overwrite
                if invalid_utf8 || current != expect {
                    return Ok(json!({
                        "ok": false,
                        "code": "conflict",
                        "message": format!("{path} changed on disk."),
                        "current": current,
                    }));
                }
            }
            write_atomic(&absolute, text.as_bytes())?;
        }
        VaultOp::Rename {
            from: from_rel,
            to: to_rel,
            optional,
        } => {
            let from = resolve(&from_rel)?;
            let to = resolve(&to_rel)?;
            if !exists(&from) {
                return Ok(if optional {
                    json!({ "ok": true })
                } else {
                    failed("error", format!("{from_rel} is missing."))
                });
            }
            // wave23: only a rename onto itself (case-only or NFC/NFD
            // respelling on a normalization-insensitive disk) may land
            // on an existing path; a different file there is never
            // overwritten, even when the names differ only by case
            let same_file = exists(&to)
                && dunce::canonicalize(&from).ok() == dunce::canonicalize(&to).ok()
                && dunce::canonicalize(&from).is_ok();
            if exists(&to) && !same_file {
                return Ok(failed("exists", format!("{to_rel} already exists.")));
            }
            check_real(&from)?;
            check_real(&to)?;
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent).map_err(err)?;
            }
            fs::rename(&from, &to).map_err(err)?;
        }
        VaultOp::Remove { path } => {
            let absolute = resolve(&path)?;
            if !exists(&absolute) {
                return Ok(json!({ "ok": true }));
            }
            check_real(&absolute)?;
            // phones have no system trash, there the vault's own deleted folder keeps it
            #[cfg(desktop)]
            let trashed = trash::delete(&absolute).is_ok();
            #[cfg(mobile)]
            let trashed = false;
            if !trashed {
                // without a system trash the file is kept in the vault's own deleted folder instead
                let (root, _) = roots()?;
                let keep = root.join(".morrow").join("deleted").join(format!(
                    "{}-{}",
                    paths::now_ms(),
                    base_name(&absolute)
                ));
                check_real(&keep)?;
                fs::create_dir_all(keep.parent().unwrap_or(&root)).map_err(err)?;
                fs::rename(&absolute, &keep).map_err(err)?;
            }
        }
        VaultOp::Delete { path } => {
            // only morrow's own bookkeeping is ever deleted outright, pages always go to the trash
            if !path.starts_with(".morrow/") || path.split('/').any(|seg| seg == "..") {
                return Ok(failed("error", "Only Morrow files can be deleted."));
            }
            let absolute = resolve(&path)?;
            check_real(&absolute)?;
            match fs::remove_file(&absolute) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    return Err(err(error))
                }
                _ => {}
            }
        }
        VaultOp::Rmdir { path } => {
            // folders that still hold something stay. what finder and explorer leave behind in a folder
            // they have shown doesn't count, a mac otherwise never empties one
            let absolute = resolve(&path)?;
            if fs::metadata(&absolute).is_ok() {
                check_real_self(&absolute)?;
            }
            if let Ok(items) = fs::read_dir(&absolute) {
                let names: Vec<String> = items
                    .flatten()
                    .map(|item| item.file_name().to_string_lossy().to_string())
                    .collect();
                if !names.is_empty()
                    && names
                        .iter()
                        .all(|name| SYSTEM_JUNK.contains(&name.as_str()))
                {
                    for name in &names {
                        let _ = fs::remove_file(absolute.join(name));
                    }
                }
            }
            let _ = fs::remove_dir(&absolute);
        }
    }
    Ok(json!({ "ok": true }))
}

// files the system keeps in folders it has shown, never anyone's notes
const SYSTEM_JUNK: [&str; 3] = [".DS_Store", "Thumbs.db", "desktop.ini"];

pub fn apply(ops: Value) -> Vec<Value> {
    let Value::Array(ops) = ops else {
        return vec![failed("error", "Invalid operations.")];
    };
    let mut results = Vec::new();
    for raw in ops {
        let result = match serde_json::from_value::<VaultOp>(raw) {
            Ok(op) => apply_one(op).unwrap_or_else(|error| failed("error", error)),
            Err(_) => failed("error", "Unknown operation."),
        };
        let ok = result["ok"].as_bool() == Some(true);
        results.push(result);
        if !ok {
            break;
        }
    }
    results
}

pub fn read_text(relative: &str) -> Result<Option<String>> {
    let absolute = resolve(relative)?;
    // patrol 1452 B2: only a genuinely missing file is None — any
    // other metadata failure (permissions, a plain file where a
    // directory belongs) is an error, or the repository's
    // fail-closed history handling never sees it on desktop
    match fs::metadata(&absolute) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(err(error)),
    }
    check_real_self(&absolute)?;
    let (text, invalid_utf8) = read_text_or_none(&absolute)?;
    if invalid_utf8 {
        // callers treat an error as "nothing readable kept yet" and
        // leave the file alone; a lossy string would parse as empty
        // settings and the next save would overwrite the bytes
        return Err(format!("{relative} is not valid UTF-8 text."));
    }
    Ok(text)
}

pub fn read_bytes(relative: &str) -> Option<Vec<u8>> {
    let absolute = resolve(relative).ok()?;
    check_real_self(&absolute).ok()?;
    let info = fs::metadata(&absolute).ok()?;
    if !info.is_file() || info.len() > MAX_FILE_BYTES {
        return None;
    }
    fs::read(absolute).ok()
}

// patrol 1732 P2: at most max_bytes (hard-capped) from the front of
// a file, so reading a stored attachment's sealed name header does
// not load a whole 100MB blob. Same path checks as read_bytes; the
// whole-file size cap does not apply to a bounded prefix.
pub fn read_bytes_prefix(relative: &str, max_bytes: usize) -> Option<Vec<u8>> {
    use std::io::Read;
    let absolute = resolve(relative).ok()?;
    check_real_self(&absolute).ok()?;
    let info = fs::metadata(&absolute).ok()?;
    if !info.is_file() {
        return None;
    }
    let cap = max_bytes.min(1024 * 1024);
    let mut file = fs::File::open(absolute).ok()?;
    let mut buffer = Vec::with_capacity(cap.min(info.len() as usize));
    file.by_ref().take(cap as u64).read_to_end(&mut buffer).ok()?;
    Some(buffer)
}

pub fn create_file(relative: &str, data: &[u8]) -> Result<()> {
    let absolute = resolve(relative)?;
    if exists(&absolute) {
        return Err("A file with that name already exists.".into());
    }
    write_atomic(&absolute, data)
}

// a file the person changed in morrow, such as a pdf they highlighted, written over the one that is there.
// it must still be there, so a file deleted or moved elsewhere in the meantime is never made again
pub fn replace_file(relative: &str, data: &[u8]) -> Result<()> {
    let absolute = resolve(relative)?;
    if !absolute.is_file() {
        return Err("The file is no longer there.".into());
    }
    write_atomic(&absolute, data)
}

pub fn path_exists(relative: &str) -> Result<bool> {
    Ok(exists(&resolve(relative)?))
}

pub fn list(relative: &str) -> Result<Vec<Value>> {
    let (root, _) = roots()?;
    let dir = resolve_in(&root, relative)?;
    // patrol 1452 B2: only a genuinely missing directory lists as
    // empty; other metadata/read_dir/entry failures are errors, or
    // an unreadable .morrow/history scans as an empty history set
    match fs::metadata(&dir) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(err(error)),
    }
    check_real_self(&dir)?;
    let mut result = Vec::new();
    let mut stack = vec![(dir, 0usize)];
    while let Some((current, depth)) = stack.pop() {
        if depth > 16 {
            continue;
        }
        let entries = match fs::read_dir(&current) {
            Ok(entries) => entries,
            // vanished between metadata and read_dir: missing, not unreadable
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(err(error)),
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(err(error)),
            };
            let kind = match entry.file_type() {
                Ok(kind) => kind,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(err(error)),
            };
            if entry.file_name().to_string_lossy().contains(TEMP_MARK) || kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                stack.push((entry.path(), depth + 1));
            } else if kind.is_file() {
                match entry.metadata() {
                    Ok(info) => result.push(json!({
                        "path": to_relative(&root, &entry.path()),
                        "size": info.len(),
                        "mtime": millis(info.modified()),
                    })),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(error) => return Err(err(error)),
                }
            }
        }
    }
    Ok(result)
}

// ---- for sync between computers

// files in the vault that sync leaves alone, written in its .morrowignore the way a .gitignore is: a pattern
// a line, *.blend, renders/, /exports/*.mp4, a ! before one to take a file back, # for a note
pub const IGNORE_FILE: &str = ".morrowignore";

#[derive(Debug, Clone)]
pub struct IgnoreRule {
    pattern: String,
    negate: bool,
    dir_only: bool,
    // with a slash before its end it is matched from the vault's top, without one against any name
    anchored: bool,
}

pub fn parse_ignore(text: &str) -> Vec<IgnoreRule> {
    text.lines()
        .filter_map(|line| {
            let line = line.trim_end_matches('\r').trim();
            if line.is_empty() || line.starts_with('#') {
                return None;
            }
            let (negate, line) = match line.strip_prefix('!') {
                Some(rest) => (true, rest),
                None => (false, line),
            };
            let dir_only = line.ends_with('/');
            let line = line.trim_end_matches('/');
            let anchored = line.contains('/');
            let pattern = line.trim_start_matches('/').to_string();
            (!pattern.is_empty()).then_some(IgnoreRule {
                pattern,
                negate,
                dir_only,
                anchored,
            })
        })
        .collect()
}

// * and ? stay within a name, ** crosses folders
fn glob(pattern: &[u8], text: &[u8]) -> bool {
    match pattern.first() {
        None => text.is_empty(),
        Some(b'*') if pattern.get(1) == Some(&b'*') => {
            let rest = pattern[2..].strip_prefix(b"/").unwrap_or(&pattern[2..]);
            // at the end it takes everything left
            if rest.is_empty() {
                return true;
            }
            (0..=text.len()).any(|at| (at == 0 || text[at - 1] == b'/') && glob(rest, &text[at..]))
                || glob(rest, text)
        }
        Some(b'*') => (0..=text.len())
            .take_while(|at| *at == 0 || text[at - 1] != b'/')
            .any(|at| glob(&pattern[1..], &text[at..])),
        Some(b'?') => text.first().is_some_and(|c| *c != b'/') && glob(&pattern[1..], &text[1..]),
        Some(c) => {
            text.first().is_some_and(|t| t.eq_ignore_ascii_case(c))
                && glob(&pattern[1..], &text[1..])
        }
    }
}

fn rule_matches(rule: &IgnoreRule, path: &str, is_dir: bool) -> bool {
    if rule.dir_only && !is_dir {
        return false;
    }
    let subject = if rule.anchored {
        path
    } else {
        path.rsplit('/').next().unwrap_or(path)
    };
    glob(rule.pattern.as_bytes(), subject.as_bytes())
}

// a path is left out when the last rule that names it says so, or a folder it is in is left out
pub fn ignored_by(rules: &[IgnoreRule], path: &str, is_dir: bool) -> bool {
    if rules.is_empty() {
        return false;
    }
    let parts: Vec<&str> = path.split('/').collect();
    for end in 1..=parts.len() {
        let prefix = parts[..end].join("/");
        let dir = end < parts.len() || is_dir;
        let mut out = false;
        for rule in rules {
            if rule_matches(rule, &prefix, dir) {
                out = !rule.negate;
            }
        }
        if out {
            return true;
        }
    }
    false
}

// the vault's rules, read again only when its .morrowignore changes
fn ignore_rules() -> std::sync::Arc<Vec<IgnoreRule>> {
    type Cached = Option<(
        PathBuf,
        Option<std::time::SystemTime>,
        std::sync::Arc<Vec<IgnoreRule>>,
    )>;
    static CACHE: Mutex<Cached> = Mutex::new(None);
    let Ok((root, _)) = roots() else {
        return std::sync::Arc::new(Vec::new());
    };
    let file = root.join(IGNORE_FILE);
    let modified = fs::metadata(&file).and_then(|info| info.modified()).ok();
    let mut cache = CACHE.lock().unwrap_or_else(|poison| poison.into_inner());
    if let Some((at, when, rules)) = cache.as_ref() {
        if *at == root && *when == modified {
            return rules.clone();
        }
    }
    let rules = std::sync::Arc::new(parse_ignore(&fs::read_to_string(&file).unwrap_or_default()));
    *cache = Some((root, modified, rules.clone()));
    rules
}

pub fn ignore_text() -> String {
    roots()
        .ok()
        .and_then(|(root, _)| fs::read_to_string(root.join(IGNORE_FILE)).ok())
        .unwrap_or_default()
}

pub fn sync_ignored(relative: &str, is_dir: bool) -> bool {
    ignored_by(&ignore_rules(), relative, is_dir)
}

// the paths left out by this vault's rules or by the ones another computer sent with its list of files
pub fn sync_ignored_paths(other: &str, paths: Vec<String>) -> Vec<String> {
    let mine = ignore_rules();
    let theirs = parse_ignore(other);
    paths
        .into_iter()
        .filter(|path| {
            path != IGNORE_FILE
                && (ignored_by(&mine, path, false) || ignored_by(&theirs, path, false))
        })
        .collect()
}

// files every computer shares: pages, attachments, the trash and the shared part of morrow's bookkeeping
pub fn is_synced_path(relative: &str) -> bool {
    // wave4: judge the path as written — a ".." segment must not let an
    // allow-listed prefix (.morrow/emoji/) reach disclosure/revision/
    // history files once resolve() folds the path
    if relative.is_empty()
        || relative.split('/').any(|seg| seg == ".." || seg == ".")
        || relative.contains(TEMP_MARK)
        || relative.contains(".morrow-move-")
    {
        return false;
    }
    // the vault's own list of what not to sync goes to the other computers, so they agree on it
    if relative == IGNORE_FILE {
        return true;
    }
    if sync_ignored(relative, false) {
        return false;
    }
    // what the vault keeps about itself goes to the other computers too: page order, flashcard progress,
    // the types picked for properties, tag colours, the sidebar's own sections and the calendars shown with
    // the tasks
    if matches!(
        relative,
        ".morrow/workspace.json"
            | ".morrow/review.json"
            | ".morrow/property-types.json"
            | ".morrow/tag-colors.json"
            | ".morrow/sidebar-sections.json"
            | ".morrow/calendars.json"
    ) || relative.starts_with(".morrow/emoji/")
    {
        return true;
    }
    !is_hidden(relative)
}

fn hash_file(absolute: &Path, size: u64, mtime: f64) -> Option<String> {
    let mut guard = HASHES.lock().ok()?;
    let cache = guard.get_or_insert_with(HashMap::new);
    if let Some((cached_size, cached_mtime, hash)) = cache.get(absolute) {
        if *cached_size == size && *cached_mtime == mtime {
            return Some(hash.clone());
        }
    }
    let data = fs::read(absolute).ok()?;
    let hash = hex(&Sha256::digest(&data));
    cache.insert(absolute.to_path_buf(), (size, mtime, hash.clone()));
    Some(hash)
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

// every synced file in the open vault with a hash of its bytes
pub fn manifest() -> Result<serde_json::Map<String, Value>> {
    let (root, _) = roots()?;
    let mut manifest = serde_json::Map::new();
    let mut count = 0usize;
    // demo-closure: wave68 Mac copy deleted the `truncated = true`
    // line to compile; in-repo we keep the signal and fail loudly —
    // a silently truncated manifest reads as "peer deleted files"
    // to sync planning and could delete local files
    let mut truncated = false;
    let mut stack = vec![(root.clone(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        if depth > MAX_DEPTH || count > MAX_FILES {
            truncated = true;
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            count += 1;
            let absolute = entry.path();
            let relative = to_relative(&root, &absolute);
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                if (is_synced_path(&relative) && !sync_ignored(&relative, true))
                    || relative == ".morrow"
                {
                    stack.push((absolute, depth + 1));
                }
            } else if kind.is_file() && is_synced_path(&relative) {
                let Ok(info) = entry.metadata() else { continue };
                if info.len() > MAX_FILE_BYTES {
                    continue;
                }
                if let Some(hash) = hash_file(&absolute, info.len(), millis(info.modified())) {
                    manifest.insert(relative, Value::String(hash));
                }
            }
        }
    }
    if truncated {
        return Err("vault too large to sync safely".to_string());
    }
    Ok(manifest)
}

pub fn synced_file_base64(relative: &str) -> Option<String> {
    use base64::Engine;
    if !is_synced_path(relative) {
        return None;
    }
    read_bytes(relative).map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes))
}

// the only non-page files a peer may receive, mirrored inbound by
// isSharedBookkeeping in src/core/syncGate.ts
fn shared_bookkeeping(relative: &str) -> bool {
    relative == IGNORE_FILE
        || matches!(
            relative,
            ".morrow/property-types.json"
                | ".morrow/tag-colors.json"
                | ".morrow/sidebar-sections.json"
        )
        || relative.starts_with(".morrow/emoji/")
}

// C2: the manifest a peer sees is gate-filtered like the files
// themselves — withheld paths and hashes (L3 titles, trash,
// bookkeeping) are never enumerated. The count of withheld entries
// is reported so the exchange can be disclosure-recorded; the
// puller's delete gate refuses withheld kinds, so their absence
// from this manifest never deletes the local copy.
pub fn peer_manifest() -> Result<(serde_json::Map<String, Value>, usize)> {
    let full = manifest()?;
    let total = full.len();
    let mut filtered = serde_json::Map::new();
    for (path, hash) in full {
        if peer_may_receive_path(&path) {
            filtered.insert(path, hash);
        }
    }
    let withheld = total - filtered.len();
    Ok((filtered, withheld))
}

fn peer_may_receive_path(relative: &str) -> bool {
    if shared_bookkeeping(relative) {
        return true;
    }
    if relative.to_lowercase().starts_with(".trash/")
        || !relative.to_lowercase().ends_with(".md")
    {
        return false;
    }
    let Some(bytes) = read_bytes(relative) else {
        return false;
    };
    let Ok(text) = std::str::from_utf8(&bytes) else {
        return false;
    };
    peer_gate_shadowed(text)
}

// C2: serving a peer is egress and is disclosure-recorded on this
// computer before anything is sent, in the same hash-chained log
// the shell appends to (.morrow/whoop-disclosure.jsonl + anchor).
// Counts only, never paths or titles. A broken, truncated or
// unanchored log refuses the serving instead of going unrecorded.
// The chain is fully re-verified here; the one-line anchor-lag
// crash window the TS log heals is accepted the same way.
static SYNC_EGRESS_LOCK: Mutex<()> = Mutex::new(());

fn iso_now() -> String {
    let ms = paths::now_ms();
    let secs = (ms / 1000) as i64;
    let days = secs.div_euclid(86_400);
    let day_secs = secs.rem_euclid(86_400);
    // civil-from-days (Howard Hinnant's algorithm)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        day_secs / 3600,
        (day_secs % 3600) / 60,
        day_secs % 60,
        ms % 1000
    )
}

pub fn record_sync_egress(summary: &str) -> Result<()> {
    use std::io::Write;
    let _guard = SYNC_EGRESS_LOCK
        .lock()
        .map_err(|_| "disclosure log lock poisoned".to_string())?;
    let root = current().ok_or_else(|| "No vault is open.".to_string())?;
    let dir = root.join(".morrow");
    fs::create_dir_all(&dir).map_err(err)?;
    let log_path = dir.join("whoop-disclosure.jsonl");
    let anchor_path = dir.join("whoop-disclosure-anchor.json");
    // a planted .morrow link must not redirect the log outside
    check_real(&log_path)?;
    check_write_target(&log_path)?;
    let existing = fs::read_to_string(&log_path).unwrap_or_default();
    let mut prev = "GENESIS".to_string();
    let mut second_last = "GENESIS".to_string();
    let mut count = 0usize;
    for line in existing.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let entry: Value = serde_json::from_str(line)
            .map_err(|_| "Disclosure log is unreadable; refusing to serve.".to_string())?;
        count += 1;
        let seq = entry["seq"].as_u64().unwrap_or(0);
        let hash = entry["hash"].as_str().unwrap_or_default().to_string();
        let input = serde_json::to_string(&json!([
            seq,
            entry["ts"].as_str().unwrap_or_default(),
            entry["actor"].as_str().unwrap_or_default(),
            entry["kind"].as_str().unwrap_or_default(),
            entry["summary"].as_str().unwrap_or_default(),
            entry["prev"].as_str().unwrap_or_default()
        ]))
        .map_err(err)?;
        if seq != count as u64
            || entry["prev"].as_str() != Some(prev.as_str())
            || hash != hex(&Sha256::digest(input.as_bytes()))
        {
            return Err("Disclosure log chain is broken; refusing to serve.".to_string());
        }
        second_last = prev;
        prev = hash;
    }
    let anchor_text = fs::read_to_string(&anchor_path).ok();
    match anchor_text {
        None => {
            if count > 0 {
                return Err(
                    "Disclosure log anchor is missing; refusing to serve.".to_string()
                );
            }
        }
        Some(text) => {
            let anchor: Value = serde_json::from_str(&text)
                .map_err(|_| "Disclosure log anchor is unreadable; refusing to serve.".to_string())?;
            let seq = anchor["seq"].as_u64().unwrap_or(u64::MAX);
            let hash = anchor["hash"].as_str().unwrap_or_default();
            let ok = (seq == count as u64 && hash == prev)
                || (count > 0 && seq == (count - 1) as u64 && hash == second_last);
            if !ok {
                return Err("Disclosure log chain is broken; refusing to serve.".to_string());
            }
        }
    }
    let entry = json!({
        "seq": count + 1,
        "ts": iso_now(),
        "actor": "system",
        "kind": "sync-egress",
        "summary": summary,
        "prev": prev,
    });
    let input = serde_json::to_string(&json!([
        count + 1,
        entry["ts"].as_str().unwrap_or_default(),
        "system",
        "sync-egress",
        summary,
        entry["prev"].as_str().unwrap_or_default()
    ]))
    .map_err(err)?;
    let hash = hex(&Sha256::digest(input.as_bytes()));
    let mut line = entry;
    line["hash"] = Value::String(hash.clone());
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(err)?;
    if !existing.is_empty() && !existing.ends_with('\n') {
        file.write_all(b"\n").map_err(err)?;
    }
    file.write_all(format!("{line}\n").as_bytes()).map_err(err)?;
    file.sync_all().map_err(err)?;
    write_atomic(
        &anchor_path,
        format!("{{\"seq\":{},\"hash\":\"{hash}\"}}\n", count + 1).as_bytes(),
    )
}

// S4 (0322+0522): serving a paired peer is egress, so it is
// classification-gated like every other channel: a plaintext page at
// L3 (every unmarked page) never leaves this computer, an encrypted
// page leaves only as ciphertext, and unstamped content (attachments,
// canvases, bookkeeping that carries titles or calendar addresses) is
// withheld rather than guessed at. Local reads (synced_file_base64,
// for conflict copies on this machine) are not gated. The bool says
// "withheld by the gate" so the puller can tell refusal from absence.
pub fn peer_file_base64(relative: &str) -> (Option<String>, bool) {
    use base64::Engine;
    if !is_synced_path(relative) {
        return (None, false);
    }
    let shared = shared_bookkeeping(relative);
    if relative.to_lowercase().starts_with(".trash/") {
        return (None, true);
    }
    if !shared && !relative.to_lowercase().ends_with(".md") {
        return (None, true);
    }
    let Some(bytes) = read_bytes(relative) else {
        return (None, false);
    };
    if !shared {
        let Ok(text) = std::str::from_utf8(&bytes) else {
            return (None, true);
        };
        if !peer_gate_shadowed(text) {
            return (None, true);
        }
    }
    (
        Some(base64::engine::general_purpose::STANDARD.encode(bytes)),
        false,
    )
}

// encrypted ciphertext, or a plaintext page explicitly below L3.
// Duplicate stamp keys resolve to the highest level, an unparseable
// classification fails closed at L3, and no stamp means L3.
//
// C1: this scanner is not a YAML parser, so it fails closed on every
// stamp construct it cannot judge exactly — quoted keys are judged
// as the key they name, explicit keys / merge keys / aliases /
// tab indentation / unclosed frontmatter withhold the page. A
// hand-written scanner that guesses is how an L3 page leaves.
fn is_level_tag(token: &str) -> bool {
    let tag = token.trim_matches(|c| c == '"' || c == '\'' || c == '[' || c == ']' || c == '#');
    tag.len() == 2
        && tag[..1].eq_ignore_ascii_case("l")
        && tag[1..].chars().all(|c| c.is_ascii_digit())
}

fn stamp_key(raw: &str) -> String {
    raw.trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .trim()
        .to_lowercase()
}

// F2 (1252): a double-quoted key decodes escapes in YAML, so
// "classific\u0061tion" IS the classification key to a parser
// while a line scanner sees a stranger. Any escaped quoted key is
// ambiguous — this scanner does not guess what it names.
fn escaped_quoted_key(raw: &str) -> bool {
    let key = raw.trim();
    key.starts_with('"') && key.contains('\\')
}

fn is_stamp_key(key: &str) -> bool {
    matches!(
        key,
        "classification" | "tags" | "tag" | "morrow-encrypted" | "synthetic"
            | "importedclassificationclaim"
    )
}

fn strip_comment(value: &str) -> &str {
    // 1332 increment F2: a value that is only a comment (`tags: # c`)
    // is an empty node in YAML — its block items / pending scalar
    // carry the stamp, and judging "# c" as a scalar hid them
    if value.trim_start().starts_with('#') {
        return "";
    }
    match value.find(" #") {
        Some(at) => value[..at].trim_end(),
        None => value,
    }
}

// 1312 F2: anchor/tag prefixes are not part of the node they prefix
// — `&a classification: L3`, `!!str "ta\\u0067s": [l3]`,
// `- &a "l\\u0033"` and `tags: &a` + block items are all stamp
// constructs to a YAML parser. Strip `&anchor` / `!tag` / `!!tag`
// prefix tokens before judging any key, value or block item, so the
// scanner judges the node itself instead of a stranger. A value that
// is only prefixes (`tags: &a`) judges as empty, and its block items
// are read as the tags they are.
fn strip_yaml_prefixes(text: &str) -> &str {
    let mut rest = text.trim();
    loop {
        let Some((first, tail)) = rest.split_once(char::is_whitespace) else {
            // a lone prefix token is an empty node with a name/tag
            return if rest.starts_with('&') || rest.starts_with('!') {
                ""
            } else {
                rest
            };
        };
        if first.starts_with('&') || first.starts_with('!') {
            rest = tail.trim_start();
        } else {
            return rest;
        }
    }
}

// a block-list item with any anchor/tag prefix removed: `- &a l3`
// and `- !!str l3` are the tag l3 to a YAML parser
fn block_item(text: &str) -> &str {
    strip_yaml_prefixes(strip_comment(text.trim()))
}

// 1352 F2: a stamp value whose flow/quote does not close on its
// own line is a multi-line node; its continuation is not judged
// here whether it arrives indented, dedented or never
fn stamp_value_unclosed(value: &str) -> bool {
    let value = value.trim();
    (value.starts_with('[') && !value.ends_with(']'))
        || (value.starts_with('{') && !value.ends_with('}'))
        || ((value.starts_with('"') || value.starts_with('\''))
            && (value.len() < 2 || !value.ends_with(&value[..1])))
}

fn peer_may_receive_page(text: &str) -> bool {
    let lines: Vec<&str> = text.lines().collect();
    if lines.first().map(|line| line.trim()) != Some("---") {
        return false;
    }
    let mut explicit: Option<u8> = None;
    let mut in_tags = false;
    let mut in_classification = false;
    // a stamp key with an empty value whose scalar sits indented on
    // the next line: `classification:\n  L3`
    let mut pending_scalar: Option<&str> = None;
    // 1352 F2: a stamp node already judged on one line can still
    // continue on the next — multi-line flow (`tags: [l1,` + `l3]`),
    // plain/quoted scalar folding (`tags: l1` + `l3`, `"l1` + `l3"`),
    // a pending scalar folding, a block item folding. The scanner
    // judged only the first line and ignored the indented
    // continuation, so the L3 half left as the L1 half. Any indented
    // continuation of a judged stamp node is ambiguous: this
    // scanner does not reassemble multi-line nodes.
    let mut stamp_node_open = false;
    let mut parent_key: Option<String> = None;
    let mut encrypted_marker = false;
    let mut ambiguous = false;
    let mut closed = false;
    let mut body_start = lines.len();
    let mut consider = |token: &str, explicit: &mut Option<u8>| {
        let value = token
            .trim()
            .trim_matches(|c| c == '"' || c == '\'' || c == '[' || c == ']' || c == ',' || c == '#')
            .to_uppercase();
        if value.is_empty() {
            return;
        }
        let rank = match value.as_str() {
            "L0" => 0,
            "L1" => 1,
            "L2" => 2,
            _ => 3,
        };
        if explicit.is_none_or(|best| rank > best) {
            *explicit = Some(rank);
        }
    };
    for (index, line) in lines.iter().enumerate().skip(1) {
        let trimmed = line.trim();
        if trimmed == "---" || trimmed == "..." {
            closed = true;
            body_start = index + 1;
            break;
        }
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if line.starts_with('\t') {
            ambiguous = true;
            continue;
        }
        if trimmed == "-" || trimmed.starts_with("- ") {
            let item = block_item(&trimmed[1..]);
            if stamp_node_open && !in_tags && !in_classification {
                ambiguous = true;
            }
            stamp_node_open = false;
            if (in_tags || in_classification) && item.is_empty() {
                // 1352 F2: `- &a` / `- !!str` / `- # c` / `-` alone:
                // the item node sits on the next line (`    l3`),
                // where this scanner never looked
                ambiguous = true;
            } else if in_tags || in_classification {
                stamp_node_open = true;
                if stamp_value_unclosed(item) {
                    ambiguous = true;
                }
            }
            if in_tags {
                // 1312 F2: `- "l\\u0033"` is the tag l3 decoded; an
                // escaped item in a tags block is not judged here
                // 1332 increment F2: an alias item (`- *a`) resolves
                // somewhere this scanner cannot see, and a block
                // scalar item (`- |`) hides its text indented below
                if item.contains('\\')
                    || item.starts_with('*')
                    || item.starts_with('|')
                    || item.starts_with('>')
                {
                    ambiguous = true;
                } else if is_level_tag(item) {
                    consider(item, &mut explicit);
                }
            } else if in_classification {
                consider(item, &mut explicit);
            }
            pending_scalar = None;
            continue;
        }
        // an explicit key (`? classification`) is not judged here
        if trimmed == "?" || trimmed.starts_with("? ") {
            let named = strip_yaml_prefixes(trimmed[1..].trim());
            if is_stamp_key(&stamp_key(named)) || escaped_quoted_key(named) {
                ambiguous = true;
            }
            in_tags = false;
            in_classification = false;
            pending_scalar = None;
            stamp_node_open = false;
            parent_key = None;
            continue;
        }
        if line.starts_with(char::is_whitespace) {
            if stamp_node_open {
                // indented continuation of a judged stamp node:
                // multi-line flow / scalar folding, not judged here
                ambiguous = true;
                continue;
            }
            // indented: a pending stamp scalar, or a nested mapping.
            // A nested stamp under an ordinary parent is not a page
            // stamp; one with no parent, or under a stamp, is not
            // judged exactly and withholds
            if let Some(kind) = pending_scalar {
                let value = strip_yaml_prefixes(strip_comment(trimmed));
                if value.is_empty() {
                    // 1332 increment F2: an anchor/tag alone on the
                    // pending line (`tags:\n  &a\n  [l3]`) prefixes
                    // the node on the next line; it does not consume
                    // the pending stamp
                } else {
                    pending_scalar = None;
                    stamp_node_open = true;
                    if stamp_value_unclosed(value) {
                        ambiguous = true;
                    }
                    if kind == "classification" {
                        consider(value, &mut explicit);
                    } else if value.contains('\\')
                        || value.starts_with('*')
                        || value.starts_with('|')
                        || value.starts_with('>')
                    {
                        // alias / block-scalar pending tags node: the
                        // level sits somewhere this scanner cannot see
                        ambiguous = true;
                    } else if is_level_tag(value) {
                        consider(value, &mut explicit);
                    }
                }
            } else if let Some((key, _)) = trimmed.split_once(':') {
                let key = strip_yaml_prefixes(key);
                if escaped_quoted_key(key) {
                    ambiguous = true;
                } else if is_stamp_key(&stamp_key(key))
                    && parent_key
                        .as_deref()
                        .is_none_or(|parent| is_stamp_key(parent))
                {
                    ambiguous = true;
                }
            }
            continue;
        }
        in_tags = false;
        in_classification = false;
        pending_scalar = None;
        let was_open = stamp_node_open;
        stamp_node_open = false;
        let Some((key, value)) = line.split_once(':') else {
            if was_open {
                // a dedented non-key line after a stamp scalar is
                // not a node this scanner can place
                ambiguous = true;
            }
            continue;
        };
        let key = strip_yaml_prefixes(key);
        if escaped_quoted_key(key) {
            ambiguous = true;
        }
        let key = stamp_key(key);
        if key == "<<" {
            // a merge key can pull stamps in from an anchor
            ambiguous = true;
        }
        parent_key = Some(key.clone());
        let value = strip_yaml_prefixes(strip_comment(value.trim()));
        if is_stamp_key(&key) && value.contains('\\') {
            // an escaped stamp value ("l\u0033") is not judged here
            ambiguous = true;
        }
        if is_stamp_key(&key) && !value.is_empty() {
            stamp_node_open = true;
            if stamp_value_unclosed(value) {
                ambiguous = true;
            }
        }
        match key.as_str() {
            "morrow-encrypted" => {
                if value.trim_matches(|c| c == '"' || c == '\'') == "aes-256-gcm" {
                    encrypted_marker = true;
                }
            }
            "classification" => {
                if value.is_empty() {
                    in_classification = true;
                    pending_scalar = Some("classification");
                } else {
                    for token in value.split(',') {
                        consider(token, &mut explicit);
                    }
                }
            }
            "tags" | "tag" => {
                if value.is_empty() {
                    in_tags = true;
                    pending_scalar = Some("tags");
                } else if value.starts_with('|') || value.starts_with('>') {
                    // 1332 increment F2: a tags block scalar
                    // (`tags: |` + indented l3) is a string node the
                    // tag reader splits; its text is not judged here
                    ambiguous = true;
                } else if value
                    .split(|c: char| c == ',' || c.is_whitespace())
                    .any(|token| {
                        token
                            .trim_matches(|c| c == '[' || c == ']' || c == '"' || c == '\'')
                            .starts_with('*')
                    })
                {
                    // an alias resolves somewhere this scanner cannot
                    // see, flow brackets included (`tags: [*a]`)
                    ambiguous = true;
                } else {
                    for token in value.split(|c: char| c == ',' || c.is_whitespace()) {
                        let tag = token.trim();
                        if is_level_tag(tag) {
                            consider(tag, &mut explicit);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if !closed || ambiguous {
        return false;
    }
    if encrypted_marker {
        // the marker is file-authored; only the shape encryptPage
        // writes (notice line, then base64) is ciphertext, a forged
        // marker over plaintext is judged as the plaintext page it is
        let body: Vec<&str> = lines[body_start..]
            .iter()
            .map(|line| line.trim())
            .filter(|line| !line.is_empty())
            .collect();
        let payload = match body.first() {
            Some(first) if first.starts_with("This page is encrypted") => &body[1..],
            _ => &body[..],
        };
        if !payload.is_empty()
            && payload.iter().all(|line| {
                line.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '/' || c == '=')
            })
        {
            // patrol 1752: an explicit L3 stamp overrides the
            // ciphertext shape — encryptPage headers carry no
            // classification, so the combination is hand-added and
            // the stamp is the author's word
            return explicit.is_none_or(|rank| rank < 3);
        }
    }
    explicit.is_some_and(|rank| rank < 3)
}

// Milestone 13 step 2 (shadow mode): event-layer true-YAML stamp
// grading beside the hand-written line scanner above, mirroring TS
// splitFrontmatter (parseSimple fast path included, patrol 1822) +
// parseYaml duplicate-stamp merging + stampsOf. The shadow only
// records divergences (peer_gate_shadowed) and is pinned by the
// corpus test; the scanner still decides what a peer receives.
// Step 3 (cutting peer grading over to this grader and deleting
// the scanner) is FROZEN until the shadow/TS equivalence holds
// under attack probing and Raymond rules on the two registered
// quirks (dup-empty-class L0 accumulator, nested classification
// top-level only) — patrol 1822 broke the equivalence twice after
// step 2 landed, so a green corpus alone does not unfreeze it.
#[derive(Clone, Debug, PartialEq)]
struct ShadowGrade {
    explicit: Option<u8>,
    synthetic: bool,
    claim: bool,
    error: bool,
    peer: bool,
}

#[derive(Debug)]
enum ShadowNode {
    Null,
    Bool(bool),
    Str(String),
    Seq(Vec<std::rc::Rc<ShadowNode>>),
    Map(Vec<(std::rc::Rc<ShadowNode>, std::rc::Rc<ShadowNode>)>),
    // an alias keeps the anchored node shared (Rc, never a subtree
    // clone — patrol 1822: 90 aliases of a 100k-item anchor cloned
    // 9M nodes on the live peer-read path) plus the anchor id, so
    // TS alias billing can be mirrored exactly (below)
    Alias(usize, std::rc::Rc<ShadowNode>),
}

fn shadow_deref(node: &ShadowNode) -> &ShadowNode {
    match node {
        ShadowNode::Alias(_, inner) => shadow_deref(inner),
        other => other,
    }
}

// TS scalar resolution for the shapes stampsOf can observe: plain
// null/bool spellings type, everything else is the string it reads
// as (numbers included — String(2) and "2" judge alike), quoted and
// block scalars are always strings, core tags type explicitly only
// when the value resolves under the tag (!!null L1 and !!bool yes
// read as strings at the TS end, patrol 1822), and unknown tags
// leave the scalar a string like the TS yaml library.
fn shadow_scalar(value: String, plain: bool, tag: Option<&yaml_rust2::parser::Tag>) -> ShadowNode {
    let null_spelling = matches!(value.as_str(), "" | "~" | "null" | "Null" | "NULL");
    if let Some(tag) = tag {
        if tag.handle == "tag:yaml.org,2002:" {
            return match tag.suffix.as_str() {
                "null" if null_spelling => ShadowNode::Null,
                "bool" => match value.as_str() {
                    "true" | "True" | "TRUE" => ShadowNode::Bool(true),
                    "false" | "False" | "FALSE" => ShadowNode::Bool(false),
                    _ => ShadowNode::Str(value),
                },
                _ => ShadowNode::Str(value),
            };
        }
        return ShadowNode::Str(value);
    }
    if plain {
        if null_spelling {
            return ShadowNode::Null;
        }
        match value.as_str() {
            "true" | "True" | "TRUE" => return ShadowNode::Bool(true),
            "false" | "False" | "FALSE" => return ShadowNode::Bool(false),
            _ => {}
        }
    }
    ShadowNode::Str(value)
}

enum ShadowFrame {
    Seq(Vec<std::rc::Rc<ShadowNode>>, usize),
    Map(
        Vec<(std::rc::Rc<ShadowNode>, std::rc::Rc<ShadowNode>)>,
        Option<std::rc::Rc<ShadowNode>>,
        usize,
    ),
}

// TS yaml alias billing (maxAliasCount in toJS), mirrored exactly
// (patrol 1822): each anchored node carries count (starting at 1
// for its own conversion, +1 per alias resolved to it) and a
// lazily computed aliasCount — the max over its subtree, where an
// alias item contributes its anchor's count x aliasCount, a scalar
// 1, an empty collection 0. An alias errors when its anchor's
// count x aliasCount passes 100. Counting alias events instead
// undercharged a three-fork chain (94 events, TS bills 2 x 64 at
// the last alias) and overcharged aliases of an empty seq (bills
// 0 at TS however many).
struct ShadowAnchor {
    node: std::rc::Rc<ShadowNode>,
    count: usize,
    alias_count: Option<usize>,
}

fn shadow_alias_count(
    node: &ShadowNode,
    anchors: &std::collections::HashMap<usize, ShadowAnchor>,
) -> usize {
    match node {
        ShadowNode::Alias(id, _) => anchors
            .get(id)
            .map(|anchor| anchor.count.saturating_mul(anchor.alias_count.unwrap_or(0)))
            .unwrap_or(0),
        ShadowNode::Seq(items) => items
            .iter()
            .map(|item| shadow_alias_count(item, anchors))
            .max()
            .unwrap_or(0),
        ShadowNode::Map(pairs) => pairs
            .iter()
            .map(|(key, value)| {
                shadow_alias_count(key, anchors).max(shadow_alias_count(value, anchors))
            })
            .max()
            .unwrap_or(0),
        _ => 1,
    }
}

struct ShadowBuilder {
    anchors: std::collections::HashMap<usize, ShadowAnchor>,
    stack: Vec<ShadowFrame>,
    root: Option<std::rc::Rc<ShadowNode>>,
    documents: usize,
    nodes: usize,
    failed: bool,
}

// caps mirror the TS end's failure shape: maxAliasCount 100 in
// toJS, and a node ceiling so a hostile frontmatter cannot make
// the shadow (which runs on every peer read) allocate unboundedly.
// Past a cap the builder stops building — later events are dropped
// unallocated, not merely marked failed while the tree keeps
// growing (patrol 1822); the parser still scans the input bytes,
// which is linear in a frontmatter the scanner already read.
const SHADOW_MAX_ALIASES: usize = 100;
const SHADOW_MAX_NODES: usize = 200_000;

impl ShadowBuilder {
    fn push(&mut self, node: std::rc::Rc<ShadowNode>, anchor: usize) {
        if self.failed {
            return;
        }
        self.nodes += 1;
        if self.nodes > SHADOW_MAX_NODES {
            self.failed = true;
            return;
        }
        if anchor != 0 {
            self.anchors.insert(
                anchor,
                ShadowAnchor {
                    node: node.clone(),
                    count: 1,
                    alias_count: None,
                },
            );
        }
        match self.stack.last_mut() {
            Some(ShadowFrame::Seq(items, _)) => items.push(node),
            Some(ShadowFrame::Map(pairs, pending, _)) => match pending.take() {
                Some(key) => pairs.push((key, node)),
                None => *pending = Some(node),
            },
            None => {
                if self.root.is_none() {
                    self.root = Some(node);
                } else {
                    self.failed = true;
                }
            }
        }
    }
}

impl yaml_rust2::parser::EventReceiver for ShadowBuilder {
    fn on_event(&mut self, event: yaml_rust2::parser::Event) {
        use yaml_rust2::parser::Event;
        use yaml_rust2::scanner::TScalarStyle;
        if self.failed {
            return;
        }
        match event {
            Event::DocumentStart => self.documents += 1,
            Event::Scalar(value, style, anchor, tag) => {
                let node = shadow_scalar(value, style == TScalarStyle::Plain, tag.as_ref());
                self.push(std::rc::Rc::new(node), anchor);
            }
            Event::Alias(anchor) => {
                let Some(found) = self.anchors.get(&anchor) else {
                    self.failed = true;
                    return;
                };
                let node = found.node.clone();
                let alias_count = match found.alias_count {
                    Some(count) => count,
                    None => shadow_alias_count(&node, &self.anchors),
                };
                let entry = self.anchors.get_mut(&anchor).expect("anchor just read");
                entry.count += 1;
                entry.alias_count = Some(alias_count);
                if entry.count.saturating_mul(alias_count) > SHADOW_MAX_ALIASES {
                    self.failed = true;
                    return;
                }
                self.push(std::rc::Rc::new(ShadowNode::Alias(anchor, node)), 0);
            }
            Event::SequenceStart(anchor, _) => {
                self.nodes += 1;
                if self.nodes > SHADOW_MAX_NODES {
                    self.failed = true;
                    return;
                }
                self.stack.push(ShadowFrame::Seq(Vec::new(), anchor));
            }
            Event::MappingStart(anchor, _) => {
                self.nodes += 1;
                if self.nodes > SHADOW_MAX_NODES {
                    self.failed = true;
                    return;
                }
                self.stack.push(ShadowFrame::Map(Vec::new(), None, anchor));
            }
            Event::SequenceEnd => match self.stack.pop() {
                Some(ShadowFrame::Seq(items, anchor)) => {
                    self.push(std::rc::Rc::new(ShadowNode::Seq(items)), anchor)
                }
                _ => self.failed = true,
            },
            Event::MappingEnd => match self.stack.pop() {
                Some(ShadowFrame::Map(pairs, pending, anchor)) => {
                    if pending.is_some() {
                        self.failed = true;
                    }
                    self.push(std::rc::Rc::new(ShadowNode::Map(pairs)), anchor);
                }
                _ => self.failed = true,
            },
            _ => {}
        }
    }
}


// splitFrontmatter, byte for byte: BOM stripped, `---` open line,
// `---`/`...` close line; no open or no close means no frontmatter
fn shadow_split(text: &str) -> Option<(&str, &str)> {
    let source = text.strip_prefix('\u{feff}').unwrap_or(text);
    let rest = source.strip_prefix("---")?;
    let rest = rest.trim_start_matches([' ', '\t']);
    let rest = rest.strip_prefix("\r\n").or_else(|| rest.strip_prefix('\n'))?;
    // the close line may be the very first line (empty block)
    let mut at = 0;
    loop {
        let line_end = rest[at..].find('\n').map(|i| at + i).unwrap_or(rest.len());
        let line = rest[at..line_end].trim_end_matches('\r');
        let marker = line.trim_end_matches([' ', '\t']);
        if marker == "---" || marker == "..." {
            let yaml = &rest[..at];
            let body = if line_end < rest.len() {
                &rest[line_end + 1..]
            } else {
                ""
            };
            return Some((yaml, body));
        }
        if line_end >= rest.len() {
            return None;
        }
        at = line_end + 1;
    }
}

// the JS whitespace set (String.trim / regex \s): White_Space plus
// U+FEFF, and not U+0085. Rust trim/is_whitespace differ both ways,
// and grading trims (stampsOf, readTags) are JS trims — fuzz2
// quoted FEFF/NEL stamp padding graded opposite under Rust trim.
fn is_js_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n'
            | '\u{b}'
            | '\u{c}'
            | '\r'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

// JS String(value ?? '') as stampsOf sees it
fn shadow_string(node: &ShadowNode) -> String {
    match shadow_deref(node) {
        ShadowNode::Null => String::new(),
        ShadowNode::Bool(value) => value.to_string(),
        ShadowNode::Str(value) => value.clone(),
        ShadowNode::Seq(items) => items
            .iter()
            .map(|item| shadow_string(item))
            .collect::<Vec<_>>()
            .join(","),
        _ => "[object Object]".to_string(),
    }
}

fn shadow_consider(explicit: &mut Option<u8>, node: &ShadowNode) {
    let value = js_trim(&shadow_string(node)).to_uppercase();
    if value.is_empty() {
        return;
    }
    let rank = match value.as_str() {
        "L0" => 0,
        "L1" => 1,
        "L2" => 2,
        _ => 3,
    };
    if explicit.is_none_or(|best| rank > best) {
        *explicit = Some(rank);
    }
}

// readTags + normalizeTag: list items that are strings/numbers, or
// a comma/space separated string; # prefix stripped, word chars
// only, never all digits, capped at 100 UTF-16 units
fn shadow_read_tags(node: &ShadowNode) -> Vec<String> {
    let raw: Vec<String> = match shadow_deref(node) {
        ShadowNode::Seq(items) => items
            .iter()
            .filter_map(|item| match shadow_deref(item) {
                ShadowNode::Str(value) => Some(value.clone()),
                _ => None,
            })
            .collect(),
        ShadowNode::Str(value) => value
            .split(|c: char| c == ',' || is_js_ws(c))
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    };
    let mut tags: Vec<String> = Vec::new();
    for tag in raw {
        let cleaned = js_trim(&tag).strip_prefix('#').unwrap_or(js_trim(&tag));
        if cleaned.is_empty()
            || cleaned.encode_utf16().count() > 100
            || !cleaned
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '/'))
            || cleaned.chars().all(|c| c.is_ascii_digit())
        {
            continue;
        }
        if !tags.iter().any(|seen| seen == cleaned) {
            tags.push(cleaned.to_string());
        }
    }
    tags
}

// TS splitFrontmatter tries parseSimple first — a hand-written
// subset (plain `key: value` lines, simple lists, flow lists of
// plain scalars) — and only falls to parseYaml (with its
// duplicate-stamp merging) when parseSimple bails. Case-variant
// duplicate stamp keys do not collide in parseSimple's exact-key
// map, so they never reach the merge: two empty classifications
// are unmarked there, synthetic is last-wins, a duplicated claim
// stands (patrol 1822 — the shadow mirrored only parseYaml and
// graded the empty pair L0, a fail-open shape). This mirrors
// parseSimple's eligibility exactly; when it holds, grading below
// follows stampsOf over the unmerged keys, otherwise the
// parseYaml merge. Values themselves come from the event tree,
// which reads the same for every shape parseSimple accepts.
fn shadow_plain_scalar(text: &str, in_list: bool) -> Option<bool> {
    // Some(true) = null spelling, Some(false) = a plain value,
    // None = parseSimple bails (UNSURE)
    if matches!(text, "" | "~" | "null" | "Null" | "NULL") {
        return Some(true);
    }
    if matches!(
        text,
        "true" | "True" | "TRUE" | "false" | "False" | "FALSE"
    ) {
        return Some(false);
    }
    let mut chars = text.chars();
    let first = chars.next()?;
    if !(first.is_ascii_alphanumeric() || matches!(first, '_' | '+' | '-')) {
        return None;
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ' ' | '.' | '/' | '+' | ',' | '-')) {
        return None;
    }
    if in_list && text.contains(',') {
        return None;
    }
    if text.starts_with('-')
        && text[1..].starts_with([' ', '\t'])
    {
        return None;
    }
    let unsigned = text.strip_prefix(['-', '+']).unwrap_or(text);
    // patrol 1852: TS plainScalar bails on /^[-+]?0[xXoO]/ with no
    // length condition — bare 0x/0o also leave parseSimple
    if unsigned.len() >= 2
        && unsigned.starts_with('0')
        && matches!(unsigned.as_bytes()[1], b'x' | b'X' | b'o' | b'O')
    {
        return None;
    }
    Some(false)
}

// patrol 1912: JS String.trim strips exactly this set (White_Space
// plus U+FEFF). Rust trim differs both ways — it keeps FEFF and
// strips U+0085 — and either direction breaks eligibility
// equivalence (FEFF flow item: shadow narrower, case-dup-empty L0
// revives; NEL flow item: shadow wider, synthetic last-wins where
// TS merges). Every trim parseSimple does must use this set.
fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_ws)
}

fn shadow_parse_simple(yaml: &str) -> bool {
    let mut keys: std::collections::HashSet<&str> = std::collections::HashSet::new();
    // the key a block list can still follow, and its items' indent
    let mut open: Option<(&str, Option<&str>)> = None;
    // patrol 1852/1912: TS parseSimple assigns into a plain object.
    // A scalar/flow __proto__ assignment goes through the prototype
    // setter and never creates an own property, so the duplicate
    // check (hasOwn) never fires — but a null-spelling assignment
    // nulls the prototype, the NEXT __proto__ assignment then
    // creates an own property, and the one after that bails. An
    // empty __proto__ assigns null first, so a following block list
    // creates the own property itself. Mirror that state machine
    // exactly; a blanket exemption is looser than TS on the null
    // sequence, treating __proto__ as a plain duplicate drops to
    // the merge and revives the case-dup-empty L0 fail-open shape.
    // (Do not "fix" the TS side instead: that pushes TS to the merge.)
    let mut proto_null = false;
    let mut proto_own = false;
    for line in yaml.split('\n') {
        if js_trim(line).is_empty() {
            continue;
        }
        // patrol 1912: the JS regex dot in SIMPLE_KEY/SIMPLE_ITEM
        // does not cross U+2028/U+2029, so any non-blank line
        // carrying one bails parseSimple; Rust trim would have
        // stripped them from flow parts and kept eligibility.
        if line.contains(['\u{2028}', '\u{2029}']) {
            return false;
        }
        if open.is_some() {
            let indent_len = line.len() - line.trim_start_matches([' ', '\t']).len();
            let rest = &line[indent_len..];
            if let Some(after_dash) = rest.strip_prefix('-') {
                if after_dash.starts_with([' ', '\t']) {
                    let indent = &line[..indent_len];
                    match open {
                        Some((_, Some(seen))) if seen != indent => return false,
                        Some((key, None)) => open = Some((key, Some(indent))),
                        _ => {}
                    }
                    let value = after_dash
                        .trim_start_matches([' ', '\t'])
                        .trim_end_matches([' ', '\t']);
                    // a list item that is null or unsure bails
                    if shadow_plain_scalar(value, false) != Some(false) {
                        return false;
                    }
                    // the list assignment lands on a null-prototype
                    // object when the open key is __proto__ (its
                    // empty assignment nulled the prototype first)
                    if matches!(open, Some(("__proto__", _))) {
                        proto_own = true;
                    }
                    continue;
                }
            }
        }
        open = None;
        if line.starts_with([' ', '\t']) {
            return false;
        }
        let Some(colon) = line.find(':') else {
            return false;
        };
        let key = line[..colon].trim_end_matches([' ', '\t']);
        let mut key_chars = key.chars();
        let Some(first) = key_chars.next() else {
            return false;
        };
        if !(first.is_ascii_alphabetic() || first == '_')
            || !key_chars
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ' ' | '-'))
        {
            return false;
        }
        if key == "__proto__" {
            if proto_own {
                return false;
            }
        } else if !keys.insert(key) {
            return false;
        }
        let after = &line[colon + 1..];
        let raw = if after.trim_matches([' ', '\t']).is_empty() {
            ""
        } else if after.starts_with([' ', '\t']) {
            after.trim_matches([' ', '\t'])
        } else {
            return false;
        };
        if raw.is_empty() {
            if key == "__proto__" {
                if proto_null {
                    proto_own = true;
                } else {
                    proto_null = true;
                }
            }
            open = Some((key, None));
            continue;
        }
        if raw.len() >= 2 && raw.starts_with('[') && raw.ends_with(']') {
            let inner = js_trim(&raw[1..raw.len() - 1]);
            if !inner.is_empty() {
                for part in inner.split(',') {
                    if shadow_plain_scalar(js_trim(part), true) != Some(false) {
                        return false;
                    }
                }
            }
            if key == "__proto__" && proto_null {
                proto_own = true;
            }
            continue;
        }
        match shadow_plain_scalar(raw, false) {
            None => return false,
            Some(is_null) => {
                if key == "__proto__" {
                    if proto_null {
                        proto_own = true;
                    } else if is_null {
                        proto_null = true;
                    }
                }
            }
        }
    }
    true
}

fn shadow_grade(text: &str) -> ShadowGrade {
    let withheld = ShadowGrade {
        explicit: None,
        synthetic: false,
        claim: false,
        error: false,
        peer: false,
    };
    let Some((yaml, body)) = shadow_split(text) else {
        return withheld;
    };
    if js_trim(yaml).is_empty() {
        return withheld;
    }
    // patrol 1912: parseSimple skips JS-blank lines (a FEFF-only
    // line included) but the event parser errors on them; when
    // eligibility holds, blank those lines out for the parser so
    // the values read as parseSimple read them. A FEFF-only line
    // is blanked on the merge path too — the TS yaml parser reads
    // it as a BOM and carries on, the event parser errors — while
    // other JS-blank lines (NBSP, VT, LS/PS) error at the TS end
    // on the merge path and must keep erroring here.
    let simple = shadow_parse_simple(yaml);
    let mut seen_content = false;
    let normalized = yaml
        .split('\n')
        .map(|line| {
            let feff_blank = line
                .chars()
                .all(|c| matches!(c, '\u{feff}' | ' ' | '\t' | '\r'));
            // the TS yaml parser tolerates FEFF-blank lines only
            // before the first mapping entry (leading BOM shape);
            // mid-document it errors, and so must the shadow
            let blank = feff_blank || (simple && js_trim(line).is_empty());
            let out = if blank && (simple || !seen_content) {
                ""
            } else {
                line
            };
            if !feff_blank && !line.trim_start_matches([' ', '\t']).starts_with('#') {
                seen_content = true;
            }
            out
        })
        .collect::<Vec<_>>()
        .join("\n");
    // fuzz2 tab shapes: the TS yaml parser accepts a tab as
    // separation after a colon (and parseSimple accepts tabs as
    // padding everywhere, block-item indent included) where the
    // event parser errors; conversely a tab-indented first mapping
    // line errors at TS while the event parser reads it. In a
    // parseSimple-eligible document every tab is structural
    // padding (plain scalars there cannot contain one), so tabs
    // become spaces; on the merge path only colon separation is
    // rewritten, and tab indentation of the first content line is
    // the TS error it is there.
    if !simple {
        let first_content = yaml.lines().find(|line| {
            !js_trim(line).is_empty()
                && !line.trim_start_matches([' ', '\t']).starts_with('#')
        });
        if let Some(line) = first_content {
            let indent = &line[..line.len() - line.trim_start_matches([' ', '\t']).len()];
            if indent.contains('\t') {
                return ShadowGrade {
                    error: true,
                    ..withheld
                };
            }
        }
    }
    let mut normalized = if simple {
        normalized.replace('\t', " ")
    } else {
        // single pass: a tab run right after a colon is separation
        let mut out = String::with_capacity(normalized.len());
        let mut after_colon = false;
        for c in normalized.chars() {
            if c == '\t' && after_colon {
                out.push(' ');
            } else {
                out.push(c);
                after_colon = c == ':';
            }
        }
        out
    };
    // one leading FEFF is the document BOM the TS parser strips
    // (a second stays part of the first key, fuzz2 ws-435)
    if let Some(rest) = normalized.strip_prefix('\u{feff}') {
        normalized = rest.to_string();
    }
    let yaml = normalized.as_str();
    let mut builder = ShadowBuilder {
        anchors: std::collections::HashMap::new(),
        stack: Vec::new(),
        root: None,
        documents: 0,
        nodes: 0,
        failed: false,
    };
    let mut parser = yaml_rust2::parser::Parser::new_from_str(yaml);
    if parser.load(&mut builder, true).is_err()
        || builder.failed
        || builder.documents > 1
        || !builder.stack.is_empty()
    {
        return ShadowGrade {
            error: true,
            ..withheld
        };
    }
    let pairs = match builder.root.as_deref().map(shadow_deref) {
        Some(ShadowNode::Map(pairs)) => pairs.clone(),
        // a null document is an empty property list at the TS end
        Some(ShadowNode::Null) | None => return withheld,
        Some(_) => {
            return ShadowGrade {
                error: true,
                ..withheld
            }
        }
    };
    // TS grading is two-layered, and fuzz2 alias shapes split the
    // layers: parseYaml's duplicate groups collect only pairs whose
    // key node is a string scalar (an alias key is invisible there,
    // and a bare alias value enters the group as the {source}
    // object its toJSON returns), while stampsOf reads the toJS
    // object, where alias keys resolve, exact keys overwrite in
    // first-insertion position, and case variants coexist. A merge
    // (group of 2+, merge path only) overrides the object entry;
    // otherwise the object entries grade. Group values below are
    // None for a bare alias (the poison object), Some otherwise.
    let mut groups: std::collections::HashMap<
        &str,
        Vec<Option<std::rc::Rc<ShadowNode>>>,
    > = std::collections::HashMap::new();
    let mut entries: Vec<(String, std::rc::Rc<ShadowNode>)> = Vec::new();
    let mut entry_index: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    for (key, value) in &pairs {
        if !matches!(key.as_ref(), ShadowNode::Alias(..)) {
            if let ShadowNode::Str(name) = shadow_deref(key) {
                let lower = name.to_lowercase();
                for stamp in [
                    "classification",
                    "synthetic",
                    "importedclassificationclaim",
                    "tags",
                    "tag",
                ] {
                    if lower == stamp {
                        let group_value = if matches!(value.as_ref(), ShadowNode::Alias(..)) {
                            None
                        } else {
                            Some(value.clone())
                        };
                        groups.entry(stamp).or_default().push(group_value);
                    }
                }
            }
        }
        let data_key = match shadow_deref(key) {
            ShadowNode::Str(name) => Some(name.clone()),
            ShadowNode::Bool(value) => Some(value.to_string()),
            ShadowNode::Null => Some(String::new()),
            _ => None,
        };
        if let Some(name) = data_key {
            match entry_index.get(&name) {
                Some(&at) => entries[at].1 = value.clone(),
                None => {
                    entry_index.insert(name.clone(), entries.len());
                    entries.push((name, value.clone()));
                }
            }
        }
    }
    let encrypted_marker = entries.iter().any(|(name, value)| {
        name == "morrow-encrypted"
            && matches!(
                shadow_deref(value),
                ShadowNode::Str(cipher) if cipher == "aes-256-gcm"
            )
    });
    // patrol 1822: parseSimple-eligible frontmatter never reaches
    // the duplicate merge (see shadow_parse_simple; `simple` above)
    let merges = |name: &str| !simple && groups.get(name).is_some_and(|v| v.len() > 1);
    let mut explicit: Option<u8> = None;
    let consider_value = |explicit: &mut Option<u8>, node: &ShadowNode| match shadow_deref(node) {
        ShadowNode::Seq(items) => {
            for item in items {
                shadow_consider(explicit, item);
            }
        }
        other => shadow_consider(explicit, other),
    };
    if merges("classification") {
        // parseYaml: highest duplicate wins, and its accumulator
        // starts at L0 — two empty classifications grade L0 at the
        // TS end; replicated here, registered for step 3. A bare
        // alias duplicate is the {source} object: bogus, so L3.
        let mut highest: Option<u8> = None;
        for value in &groups["classification"] {
            match value {
                Some(node) => consider_value(&mut highest, node),
                None => shadow_consider(
                    &mut highest,
                    &ShadowNode::Str("[object Object]".to_string()),
                ),
            }
        }
        explicit = Some(highest.unwrap_or(0));
    } else {
        for (name, value) in &entries {
            if name.to_lowercase() == "classification" {
                consider_value(&mut explicit, value);
            }
        }
    }
    // stampsOf: value === true or String(value) trims to "true" —
    // a list holding true stringifies to "true" too (fuzz2)
    let is_true = |node: &ShadowNode| {
        js_trim(&shadow_string(node)).eq_ignore_ascii_case("true")
    };
    let synthetic = if merges("synthetic") {
        groups["synthetic"]
            .iter()
            .all(|value| value.as_ref().is_some_and(|node| is_true(node)))
    } else {
        // stampsOf overwrites per entry: last synthetic entry wins
        entries
            .iter()
            .rev()
            .find(|(name, _)| name.to_lowercase() == "synthetic")
            .is_some_and(|(_, value)| is_true(value))
    };
    // a duplicated claim is dropped by the parseYaml merge (the
    // object entry goes with it); otherwise presence in the object
    let claim = if merges("importedclassificationclaim") {
        false
    } else {
        entries
            .iter()
            .any(|(name, _)| name.to_lowercase() == "importedclassificationclaim")
    };
    for name in ["tags", "tag"] {
        let mut tag_nodes: Vec<std::rc::Rc<ShadowNode>> = Vec::new();
        if merges(name) {
            let mut items = Vec::new();
            for value in &groups[name] {
                match value {
                    // the {source} object is no string/number tag
                    // item; readTags drops it from the union
                    None => {}
                    Some(node) => match shadow_deref(node) {
                        ShadowNode::Seq(list) => items.extend(list.iter().cloned()),
                        _ => items.push(node.clone()),
                    },
                }
            }
            tag_nodes.push(std::rc::Rc::new(ShadowNode::Seq(items)));
        } else {
            for (entry_name, value) in &entries {
                if entry_name.to_lowercase() == name {
                    tag_nodes.push(value.clone());
                }
            }
        }
        for node in &tag_nodes {
            for tag in shadow_read_tags(node) {
                let lower = tag.to_lowercase();
                if lower.len() == 2
                    && lower.starts_with('l')
                    && matches!(lower.as_bytes()[1], b'0'..=b'3')
                {
                    shadow_consider(&mut explicit, &ShadowNode::Str(tag));
                }
            }
        }
    }
    // peer decision mirrors the scanner's outer shape so the diff
    // isolates grading: ciphertext shape serves unless an explicit
    // L3 overrides it (patrol 1752), otherwise explicit below L3
    let mut peer = explicit.is_some_and(|rank| rank < 3);
    if encrypted_marker {
        let lines: Vec<&str> = body
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect();
        let payload = match lines.first() {
            Some(first) if first.starts_with("This page is encrypted") => &lines[1..],
            _ => &lines[..],
        };
        if !payload.is_empty()
            && payload.iter().all(|line| {
                line.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '/' || c == '=')
            })
        {
            peer = explicit.is_none_or(|rank| rank < 3);
        }
    }
    ShadowGrade {
        explicit,
        synthetic,
        claim,
        error: false,
        peer,
    }
}

// shadow mode wiring: the scanner's answer is returned unchanged;
// a divergence is counted and logged (verdicts only, never content
// or paths), first twenty in full so a divergent vault cannot spam
static SHADOW_DIVERGENCES: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

fn peer_gate_shadowed(text: &str) -> bool {
    let live = peer_may_receive_page(text);
    let shadow = shadow_grade(text);
    if shadow.peer != live {
        let count = SHADOW_DIVERGENCES.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        if count <= 20 {
            eprintln!(
                "[whoop-shadow] yaml stamp divergence #{count}: scanner={} shadow={} explicit={:?} error={}",
                if live { "serve" } else { "withhold" },
                if shadow.peer { "serve" } else { "withhold" },
                shadow.explicit,
                shadow.error
            );
        }
    }
    live
}

// writes a file that came from another computer, only when this computer's copy is still the one the plan saw
pub fn write_synced(relative: &str, data: &str, expect: Option<String>) -> Result<Value> {
    use base64::Engine;
    if !is_synced_path(relative) {
        return Ok(failed("error", "Invalid file."));
    }
    let absolute = resolve(relative)?;
    check_real(&absolute)?;
    // same final-component link refusal as VaultOp::Write, before the
    // hash read below follows it out of the vault
    check_write_target(&absolute)?;
    let current = fs::read(&absolute)
        .ok()
        .map(|bytes| hex(&Sha256::digest(&bytes)));
    if current != expect {
        return Ok(json!({
            "ok": false,
            "code": "conflict",
            "message": format!("{relative} changed meanwhile."),
            "current": null,
        }));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(err)?;
    write_atomic(&absolute, &bytes)?;
    Ok(json!({ "ok": true }))
}

fn valid_id(id: &str) -> bool {
    (8..=64).contains(&id.len())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

// each vault has an id, so two computers only sync folders that are copies of the same vault
pub fn identity() -> Result<Value> {
    let (root, _) = roots()?;
    let file = root.join(".morrow").join("vault.json");
    let name = display_name(&root);
    if let Some(id) = paths::read_json(&file).and_then(|raw| raw["id"].as_str().map(String::from)) {
        if valid_id(&id) {
            return Ok(json!({ "id": id, "name": name }));
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    let body = format!(
        "{}\n",
        serde_json::to_string_pretty(&json!({ "version": 1, "id": id })).map_err(err)?
    );
    write_atomic(&file, body.as_bytes())?;
    Ok(json!({ "id": id, "name": name }))
}

// names the open vault, an empty name or the folder's own name goes back to the folder's name
pub fn rename(name: &str) -> Result<Value> {
    let (root, _) = roots()?;
    // the id is made first, so the file the name is kept in always has one
    identity()?;
    let file = root.join(".morrow").join("vault.json");
    let mut raw = paths::read_json(&file)
        .filter(Value::is_object)
        .ok_or("The vault's settings could not be read.")?;
    let name: String = name.trim().chars().take(MAX_NAME).collect();
    if name.is_empty() || name == base_name(&root) {
        if let Some(fields) = raw.as_object_mut() {
            fields.remove("name");
        }
    } else {
        raw["name"] = json!(name);
    }
    let body = format!("{}\n", serde_json::to_string_pretty(&raw).map_err(err)?);
    write_atomic(&file, body.as_bytes())?;
    Ok(json!({ "name": display_name(&root) }))
}

// prepares an empty folder to become a copy of a vault on another computer
pub fn prepare_copy(dir: &str, vault_id: &str) -> Value {
    let path = Path::new(dir);
    if !path.is_absolute() || !valid_id(vault_id) {
        return json!({ "ok": false, "error": "Invalid folder." });
    }
    // only the folder just picked (or just created by the app) may be
    // prepared; the slot is not spent here because select on the same
    // folder follows and spends it
    if !authorized_by_slot(&normalize(path)) {
        return json!({
            "ok": false,
            "error": "Choose the folder in the folder picker first."
        });
    }
    let Ok(entries) = fs::read_dir(path) else {
        return json!({ "ok": false, "error": "That folder does not exist." });
    };
    if entries
        .flatten()
        .any(|entry| !entry.file_name().to_string_lossy().starts_with('.'))
    {
        return json!({ "ok": false, "error": "Choose an empty folder for the copy." });
    }
    if fs::symlink_metadata(path.join(".morrow"))
        .map(|info| info.file_type().is_symlink())
        .unwrap_or(false)
    {
        return json!({ "ok": false, "error": "Choose an empty folder for the copy." });
    }
    let body = format!("{}\n", json!({ "version": 1, "id": vault_id }));
    match paths::write_atomic_plain(&path.join(".morrow").join("vault.json"), body.as_bytes()) {
        Ok(()) => json!({ "ok": true }),
        Err(error) => json!({ "ok": false, "error": error.to_string() }),
    }
}

pub fn read_sync_base(peer_id: &str) -> Value {
    let Some(root) = current().filter(|_| valid_id(peer_id)) else {
        return json!({});
    };
    paths::read_json(
        &root
            .join(".morrow")
            .join("sync")
            .join(format!("{peer_id}.json")),
    )
    .map(|raw| raw["files"].clone())
    .filter(Value::is_object)
    .unwrap_or_else(|| json!({}))
}

pub fn write_sync_base(peer_id: &str, files: Value) -> Result<()> {
    let Some(root) = current().filter(|_| valid_id(peer_id) && files.is_object()) else {
        return Ok(());
    };
    let body = json!({ "version": 1, "files": files }).to_string();
    write_atomic(
        &root
            .join(".morrow")
            .join("sync")
            .join(format!("{peer_id}.json")),
        body.as_bytes(),
    )
}

fn extension(path: &str) -> String {
    Path::new(path)
        .extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

// pictures, sound, video and pdfs open in the app the system uses for them. nothing that could run as a
// program is ever opened this way, whatever is in the vault
pub fn openable(path: &str) -> bool {
    matches!(
        extension(path).as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "avif"
            | "bmp"
            | "svg"
            | "ico"
            | "tif"
            | "tiff"
            | "heic"
            | "mp3"
            | "m4a"
            | "wav"
            | "ogg"
            | "oga"
            | "flac"
            | "aac"
            | "opus"
            | "mp4"
            | "m4v"
            | "webm"
            | "mov"
            | "mkv"
            | "pdf"
    )
}

// documents a link in a page can open straight away. anything else, a program above all, is only shown in
// its folder, so a link can never run something
fn openable_document(path: &str) -> bool {
    matches!(
        extension(path).as_str(),
        "txt"
            | "md"
            | "markdown"
            | "csv"
            | "rtf"
            | "doc"
            | "docx"
            | "xls"
            | "xlsx"
            | "ppt"
            | "pptx"
            | "odt"
            | "ods"
            | "odp"
            | "epub"
            | "htm"
            | "html"
            | "json"
            | "xml"
            | "zip"
            | "7z"
            | "rar"
            | "tar"
            | "gz"
    )
}

pub enum LinkAction {
    Open(PathBuf),
    Reveal(PathBuf),
}

// a link to a file or folder on the computer: file:// addresses, paths from the home folder or a drive, and
// paths relative to the page the link is in, like ../Reading/paper.pdf
pub fn local_link(href: &str, page_path: Option<&str>) -> Option<LinkAction> {
    let value = href.trim();
    if value.is_empty() {
        return None;
    }
    let target = if value.to_ascii_lowercase().starts_with("file:") {
        url::Url::parse(value).ok()?.to_file_path().ok()?
    } else {
        let decoded = percent_encoding::percent_decode_str(value)
            .decode_utf8()
            .ok()?
            .into_owned();
        if let Some(rest) = decoded
            .strip_prefix("~/")
            .or_else(|| decoded.strip_prefix("~\\"))
        {
            paths::home_dir().join(rest)
        } else if Path::new(&decoded).is_absolute() {
            PathBuf::from(decoded)
        } else {
            let (root, _) = roots().ok()?;
            let from = match page_path.filter(|path| !path.is_empty()) {
                Some(page) => resolve_in(&root, page).ok()?.parent()?.to_path_buf(),
                None => root,
            };
            normalize(&from.join(decoded))
        }
    };
    let info = fs::metadata(&target).ok()?;
    let text = target.to_string_lossy();
    if info.is_dir() || openable(&text) || openable_document(&text) {
        Some(LinkAction::Open(target))
    } else {
        Some(LinkAction::Reveal(target))
    }
}

// the absolute path of a vault file for the file protocol, None when it is
// outside the vault. canonicalised, so a link inside the vault cannot
// serve a file outside it
pub fn file_path(relative: &str) -> Option<PathBuf> {
    check_real_self(&resolve(relative).ok()?).ok()
}

// changes are gathered for a moment, then each path is looked at once
fn start_watching(
    root: &Path,
    on_changes: impl Fn(Vec<Value>) + Send + 'static,
) -> Option<notify::RecommendedWatcher> {
    use notify::{RecursiveMode, Watcher};
    let (send, receive) = mpsc::channel::<PathBuf>();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(event) = event {
            for path in event.paths {
                let _ = send.send(path);
            }
        }
    })
    .ok()?;
    watcher.watch(root, RecursiveMode::Recursive).ok()?;
    let root = root.to_path_buf();
    std::thread::spawn(move || loop {
        // the channel closes when the watcher is dropped, which ends this thread
        let Ok(first) = receive.recv() else { return };
        let mut pending: HashSet<PathBuf> = HashSet::from([first]);
        while let Ok(more) = receive.recv_timeout(Duration::from_millis(150)) {
            pending.insert(more);
        }
        let mut changes = Vec::new();
        for absolute in pending {
            let relative = to_relative(&root, &absolute);
            // stranded-temp churn is this save's own step-aside; a
            // truly stranded page is recovered at load, not live
            if relative.is_empty()
                || relative.contains(TEMP_MARK)
                || is_hidden(&relative)
                || has_stranded_move_segment(&relative)
            {
                continue;
            }
            describe(&root, &absolute, &relative, &mut changes, 0);
        }
        if !changes.is_empty() {
            on_changes(changes);
        }
    });
    Some(watcher)
}

fn describe(root: &Path, absolute: &Path, relative: &str, changes: &mut Vec<Value>, depth: usize) {
    let Ok(info) = fs::symlink_metadata(absolute) else {
        let page = is_page(relative);
        changes.push(json!({
            "path": relative,
            "text": null,
            "mtime": paths::now_ms(),
            "birthtime": 0,
            "dir": !page,
            "other": !page,
        }));
        return;
    };
    if info.file_type().is_symlink() {
        return;
    }
    if info.is_dir() {
        // a folder moved in from elsewhere arrives as one event, its contents are reported one by one
        if depth > 16 {
            return;
        }
        let Ok(entries) = fs::read_dir(absolute) else {
            return;
        };
        for entry in entries.flatten() {
            let child = entry.path();
            let child_relative = to_relative(root, &child);
            if entry.file_name().to_string_lossy().contains(TEMP_MARK)
                || is_hidden(&child_relative)
                || has_stranded_move_segment(&child_relative)
            {
                continue;
            }
            describe(root, &child, &child_relative, changes, depth + 1);
        }
    } else if info.is_file() {
        let mtime = millis(info.modified());
        let birthtime = birth(&info);
        if !is_page(relative) {
            changes.push(json!({ "path": relative, "text": "", "mtime": mtime, "birthtime": birthtime, "other": true }));
        } else if info.len() <= MAX_TEXT_BYTES {
            if let Ok(bytes) = fs::read(absolute) {
                // wave24: mark non-UTF-8 so the page goes read only
                // instead of the lossy text being parsed and saved back
                changes.push(json!({
                    "path": relative,
                    "text": String::from_utf8_lossy(&bytes),
                    "invalidUtf8": std::str::from_utf8(&bytes).is_err(),
                    "mtime": mtime,
                    "birthtime": birthtime,
                }));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Milestone 13 step 1: the shared YAML stamp corpus. The TS end
    // (src/shell/yamlStampCorpus.test.ts) pins splitFrontmatter +
    // stampsOf against the same fixture; here peer_may_receive_page
    // is pinned against it, so the two graders diff case by case.
    // Divergences carry a verdict in the fixture and are registered
    // in the ledger; this test changes no grading. The isolated
    // harness (hidden_files/rust-vault-tests) needs fixtures/ copied
    // beside src/ for include_str! to resolve.
    // Patrol 1822: caps bound the shadow's building, not just its
    // verdict — past the node ceiling later events drop unallocated,
    // and aliases share the anchored subtree instead of cloning it
    // (90 aliases of a 100k-item anchor grade, they do not allocate
    // 9M nodes on the peer-read path).
    #[test]
    fn shadow_caps_stop_building() {
        let mut many = String::from("---\nclassification: L1\nx: [");
        for _ in 0..210_000 {
            many.push_str("1,");
        }
        many.push_str("]\n---\nbody\n");
        let grade = shadow_grade(&many);
        assert!(grade.error && !grade.peer, "{grade:?}");

        let mut aliased = String::from("---\nclassification: L1\na: &a [");
        for _ in 0..100_000 {
            aliased.push_str("1,");
        }
        aliased.push_str("]\nx: [");
        for _ in 0..90 {
            aliased.push_str("*a,");
        }
        aliased.push_str("]\n---\nbody\n");
        let grade = shadow_grade(&aliased);
        assert_eq!(grade.explicit, Some(1), "{grade:?}");
        assert!(grade.peer && !grade.error, "{grade:?}");
    }

    #[test]
    fn yaml_stamp_corpus_peer_gate() {
        let corpus: Value =
            serde_json::from_str(include_str!("../fixtures/yaml-stamp-corpus.json")).unwrap();
        let cases = corpus["cases"].as_array().unwrap();
        assert!(cases.len() >= 80, "corpus shrank: {}", cases.len());
        // patrol 1822 P2: ids unique on this end too — the
        // encrypted-cipher whitelist is by id, a duplicate id would
        // smuggle a second case past the looser gates below
        let mut ids = std::collections::HashSet::new();
        for case in cases {
            assert!(ids.insert(case["id"].as_str().unwrap()), "duplicate corpus id");
        }
        let mut mismatches = Vec::new();
        for case in cases {
            let id = case["id"].as_str().unwrap();
            let text = case["text"].as_str().unwrap();
            let expected = case["rustPeer"].as_bool().unwrap();
            if peer_may_receive_page(text) != expected {
                mismatches.push(id.to_string());
            }
            assert_ne!(case["verdict"].as_str(), Some("rust-looser"), "case {id}");
            // Patrol 1752: the verdict label must not hide a looser
            // case — Rust serving where the pinned TS grading would
            // not is rust-looser whatever the label says. Sole
            // exception: encrypted-cipher (ciphertext shape, no
            // stamp), whitelisted by id with its note in the fixture.
            let ts = &case["ts"];
            let ts_serves = ts["explicit"].as_u64().is_some_and(|rank| rank < 3)
                && ts["error"].as_bool() == Some(false);
            assert!(
                !(expected && !ts_serves && id != "encrypted-cipher"),
                "rust-looser hidden by verdict label: case {id}"
            );
        }
        assert!(mismatches.is_empty(), "corpus mismatches: {mismatches:?}");
        // milestone 13 step 2: shadow grading pinned per case, and
        // never looser than the TS end (encrypted-cipher excepted)
        let mut shadow_mismatches = Vec::new();
        for case in cases {
            let id = case["id"].as_str().unwrap();
            let grade = shadow_grade(case["text"].as_str().unwrap());
            let want = &case["shadow"];
            let pinned = ShadowGrade {
                explicit: want["explicit"].as_u64().map(|rank| rank as u8),
                synthetic: want["synthetic"].as_bool().unwrap(),
                claim: want["claim"].as_bool().unwrap(),
                error: want["error"].as_bool().unwrap(),
                peer: want["peer"].as_bool().unwrap(),
            };
            if grade != pinned {
                shadow_mismatches.push(format!("{id}: got {grade:?} want {pinned:?}"));
            }
            let ts = &case["ts"];
            let ts_serves = ts["explicit"].as_u64().is_some_and(|rank| rank < 3)
                && ts["error"].as_bool() == Some(false);
            assert!(
                !(grade.peer && !ts_serves && id != "encrypted-cipher"),
                "shadow looser than TS: case {id}"
            );
        }
        assert!(shadow_mismatches.is_empty(), "shadow mismatches: {shadow_mismatches:#?}");
    }

    #[test]
    fn yaml_stamp_eligibility_fuzz_shadow_matches_ts() {
        // patrol 1912 + fuzz2: 1268 seeded generated cases
        // (object-semantics keys, Unicode whitespace full set,
        // duplicate sequences, flow nesting, anchor/alias combos);
        // shadow pinned == TS grading in the fixture, TS end pins
        // the same fixture in yamlStampFuzz.test.ts
        let fixture: Value =
            serde_json::from_str(include_str!("../fixtures/yaml-stamp-fuzz.json")).unwrap();
        let cases = fixture["cases"].as_array().unwrap();
        assert_eq!(cases.len(), 1268, "fuzz fixture shrank");
        let mut mismatches = Vec::new();
        for case in cases {
            let id = case["id"].as_str().unwrap();
            let grade = shadow_grade(case["text"].as_str().unwrap());
            let want = &case["shadow"];
            let pinned = ShadowGrade {
                explicit: want["explicit"].as_u64().map(|rank| rank as u8),
                synthetic: want["synthetic"].as_bool().unwrap(),
                claim: want["claim"].as_bool().unwrap(),
                error: want["error"].as_bool().unwrap(),
                peer: want["peer"].as_bool().unwrap(),
            };
            if grade != pinned {
                mismatches.push(format!("{id}: got {grade:?} want {pinned:?}"));
            }
        }
        assert!(mismatches.is_empty(), "fuzz mismatches: {mismatches:#?}");
    }

    #[test]
    fn paths_stay_inside_the_vault() {
        let root = Path::new("/notes");
        assert_eq!(
            resolve_in(root, "a/b.md").unwrap(),
            Path::new("/notes/a/b.md")
        );
        assert!(resolve_in(root, "../etc/passwd").is_err());
        assert!(resolve_in(root, "a/../../x").is_err());
        assert!(resolve_in(root, "/etc/passwd").is_err());
        assert!(resolve_in(root, "a\\b").is_err());
        assert!(resolve_in(root, "").is_err());
        assert_eq!(
            resolve_in(root, "a/../b.md").unwrap(),
            Path::new("/notes/b.md")
        );
    }

    #[test]
    fn leaves_out_what_morrowignore_names() {
        let rules = parse_ignore(
            "# heavy files\n*.blend\nrenders/\n/exports/*.mp4\n**/cache/**\n!keep.blend\n",
        );
        let out = |path: &str| ignored_by(&rules, path, false);
        assert!(out("scene.blend"));
        assert!(out("Projects/Car/scene.BLEND"));
        assert!(!out("Projects/keep.blend"));
        assert!(out("Projects/renders/frame1.png"));
        assert!(!out("renders.md"));
        assert!(out("exports/film.mp4"));
        assert!(!out("Projects/exports/film.mp4"));
        assert!(out("x/cache/y/z.bin"));
        assert!(!out("Notes/Idea.md"));
    }

    #[test]
    fn hidden_and_synced_paths() {
        assert!(is_hidden(".morrow/history/x.json"));
        assert!(!is_hidden(".trash/Old.md"));
        assert!(is_hidden("a/.trash/x"));
        // wave24: a stranded mid-swap page is shown, not hidden
        assert!(!is_hidden(".morrow-move-1-abcd1234"));
        assert!(!is_hidden(".morrow-move-1-abcd1234.md"));
        assert!(!is_hidden("Parent/.morrow-move-2-zzzz9999/Child.md"));
        assert!(!is_hidden(".morrow-move-1-abcd1234/attachments/pic.png"));
        assert!(is_hidden(".morrow-move-x-abcd1234"));
        assert!(is_hidden(".morrow-move-1-"));
        assert!(has_stranded_move_segment("a/.morrow-move-3-abc/Child.md"));
        assert!(!has_stranded_move_segment("Notes/Page.md"));
        assert!(is_synced_path(".morrow/workspace.json"));
        assert!(!is_synced_path(".morrow/recent.json"));
        assert!(is_synced_path(".morrow/tag-colors.json"));
        assert!(is_synced_path(".morrow/sidebar-sections.json"));
        assert!(is_synced_path(".morrow/calendars.json"));
        assert!(is_synced_path(".morrow/emoji/party_cat.png"));
        assert!(is_synced_path("Notes/Page.md"));
    }

    // S4: LAN serving is classification-gated egress
    #[test]
    fn peer_gate_withholds_l3_and_unmarked_plaintext() {
        assert!(!peer_may_receive_page("# Title\n\nbody\n"));
        assert!(!peer_may_receive_page(
            "---\nclassification: L3\n---\nsecret\n"
        ));
        assert!(!peer_may_receive_page(
            "---\nclassification: L0\nclassification: L3\n---\nsecret\n"
        ));
        assert!(!peer_may_receive_page(
            "---\nclassification: bogus\n---\nsecret\n"
        ));
        assert!(!peer_may_receive_page("---\ntags: [l3]\n---\nsecret\n"));
        assert!(peer_may_receive_page(
            "---\nclassification: L1\n---\nbody\n"
        ));
        assert!(peer_may_receive_page("---\ntags:\n  - l2\n  - matter\n---\nbody\n"));
        assert!(peer_may_receive_page("---\ntags: [l1, matter]\n---\nbody\n"));
        // ciphertext leaves; a forged marker over plaintext does not
        assert!(peer_may_receive_page(
            "---\nmorrow-encrypted: aes-256-gcm\nsalt: AA==\niv: AA==\n---\nThis page is encrypted with a password in Morrow.\n\nY2lwaGVy\n"
        ));
        assert!(!peer_may_receive_page(
            "---\nmorrow-encrypted: aes-256-gcm\nclassification: L3\n---\nsecret plaintext body!\n"
        ));
        // C1: quoted/explicit keys, block-tag comments and the other
        // YAML shapes a line scanner used to miss — each of these is
        // L3 to a real parser and must not leave as the L1 beside it
        for text in [
            "---\n\"classification\": L3\nclassification: L1\n---\nsecret\n",
            "---\n'classification': L3\nclassification: L1\n---\nsecret\n",
            "---\n? classification\n: L3\nclassification: L1\n---\nsecret\n",
            "---\nclassification: L1\ntags:\n  - l3 # matter note\n---\nsecret\n",
            "---\nclassification: L1\n\"tags\": [l3]\n---\nsecret\n",
            "---\nclassification:\n  - L3\nclassification: L1\n---\nsecret\n",
            "---\nclassification:\n  L3\nclassification: L1\n---\nsecret\n",
            "---\nclassification: L1\ntags:\n  - &a l3\n---\nsecret\n",
            "---\nclassification: L1\ntags: *shared\n---\nsecret\n",
            "---\nclassification: L1\n<<: *base\n---\nsecret\n",
            "---\nclassification: L1\n",
            // F2 (1252): escaped double-quoted keys decode to stamp
            // keys in YAML; the scanner must not serve beside them
            "---\n\"classific\\u0061tion\": L3\nclassification: L1\n---\nsecret\n",
            "---\n\"classific\\x61tion\": L3\nclassification: L1\n---\nsecret\n",
            "---\n\"ta\\u0067s\": [l3]\nclassification: L1\n---\nsecret\n",
            "---\nclassification: L1\ntags: [\"l\\u0033\"]\n---\nsecret\n",
            // 1312 F2: anchor/tag-prefixed keys (plain and escaped),
            // escaped tags block items, anchor/tag-only tags values
            // whose block items carry the level
            "---\n&a \"classific\\u0061tion\": L3\nclassification: L1\n---\nsecret\n",
            "---\n!!str \"classific\\u0061tion\": L3\nclassification: L1\n---\nsecret\n",
            "---\n? &a \"classific\\u0061tion\"\n: L3\nclassification: L1\n---\nsecret\n",
            "---\n&a classification: L3\nclassification: L1\n---\nsecret\n",
            "---\nclassification: L1\ntags:\n  - \"l\\u0033\"\n---\nsecret\n",
            "---\nclassification: L1\ntags:\n  - &a \"l\\u0033\"\n---\nsecret\n",
            "---\nclassification: L1\ntags: &a\n  - l3\n---\nsecret\n",
            "---\nclassification: L1\ntags: !!seq\n  - l3\n---\nsecret\n",
            "---\nclassification: L1\ntags:\n  \"l\\u0033\"\n---\nsecret\n",
            // 1332 increment F2: comment-only stamp values whose
            // block items / pending scalar carry the level, tags
            // aliases in block/flow/pending form, an anchor alone
            // on the pending line, tags block scalars
            "---\nclassification: L1\ntags: # comment\n  - l3\n---\nsecret\n",
            "---\nclassification: L1\nclassification: # c\n  L3\n---\nsecret\n",
            "---\nclassification: L1\nx: &a l3\ntags:\n  - *a\n---\nsecret\n",
            "---\nclassification: L1\nx: &a l3\ntags: [*a]\n---\nsecret\n",
            "---\nclassification: L1\nx: &a l3\ntags:\n  *a\n---\nsecret\n",
            "---\nclassification: L1\ntags:\n  &a\n  [l3]\n---\nsecret\n",
            "---\nclassification: L1\nclassification:\n  &a\n  L3\n---\nsecret\n",
            "---\nclassification: L1\ntags: |\n  l3\n---\nsecret\n",
            "---\nclassification: L1\ntags: >\n  l3\n---\nsecret\n",
            // 1352 F2: multi-line stamp nodes — flow, plain/quoted
            // scalar folding, classification folding, block-item
            // nodes on the next line. TS parses every one as l3/L3;
            // the scanner judged only the first line
            "---\nclassification: L1\ntags: [l1,\n  l3]\n---\nsecret\n",
            "---\nclassification: L1\ntags: [\n  l3]\n---\nsecret\n",
            "---\nclassification: L1\ntags: &a [l1,\n  l3]\n---\nsecret\n",
            "---\nclassification: [L1,\n  L3]\n---\nsecret\n",
            "---\nclassification: L1\ntags: l1\n  l3\n---\nsecret\n",
            "---\nclassification: L1\ntags: \"l1\n  l3\"\n---\nsecret\n",
            "---\nclassification: L1\ntags: 'l1\n  l3'\n---\nsecret\n",
            "---\nclassification: L1\n  L3\n---\nsecret\n",
            "---\nclassification: L1\ntags:\n  - &a\n    l3\n---\nsecret\n",
            "---\nclassification: L1\ntags:\n  - !!str\n    l3\n---\nsecret\n",
            "---\nclassification: L1\ntags:\n  - # c\n    l3\n---\nsecret\n",
            "---\nclassification:\n  L1\n  L3\n---\nsecret\n",
            "---\nclassification: L1\ntags:\n  [l1,\n   l3]\n---\nsecret\n",
            "---\nclassification: L1\ntags:\n  - l1\n    l3\n---\nsecret\n",
        ] {
            assert!(!peer_may_receive_page(text), "served: {text:?}");
        }
        // ordinary low pages still serve, comments and all
        assert!(peer_may_receive_page(
            "---\nclassification: L1 # open matter\ntags:\n  - l1 # note\n  - matter\n---\nbody\n"
        ));
        // 1332 increment F2 controls: comment-only tags value with
        // low block items, anchor-only pending line over a low flow
        // list, a block scalar under an ordinary key
        assert!(peer_may_receive_page(
            "---\nclassification: L1\ntags: # note\n  - l1\n---\nbody\n"
        ));
        assert!(peer_may_receive_page(
            "---\nclassification: L1\ntags:\n  &a\n  [l1]\n---\nbody\n"
        ));
        assert!(peer_may_receive_page(
            "---\ntitle: |\n  multi\n  line\nclassification: L1\n---\nbody\n"
        ));
        assert!(peer_may_receive_page(
            "---\ntitle: \"Quoted: title\"\nclassification: L2\nproperties:\n  classification: L3\n---\nbody\n"
        ));
        // 1352 F2 controls: closed flow/quoted stamps, block items
        // and an ordinary nested mapping after a stamp still serve
        assert!(peer_may_receive_page(
            "---\nclassification: L1\ntags: [l1, matter]\ntitle: x\n---\nbody\n"
        ));
        assert!(peer_may_receive_page(
            "---\nclassification: \"L1\"\ntags:\n  - l1\n  - matter\n---\nbody\n"
        ));
        assert!(peer_may_receive_page(
            "---\nclassification: L1\nproperties:\n  note: multi\n  other: line\n---\nbody\n"
        ));
    }

    #[test]
    fn cloud_copy_leaves_history_behind() {
        assert!(copy_excluded(Path::new(".morrow/history")));
        assert!(copy_excluded(Path::new(".morrow/whoop-revisions.json")));
        // C4: trash, the disclosure log and per-computer bookkeeping
        // stay behind too
        assert!(copy_excluded(Path::new(".trash")));
        assert!(copy_excluded(Path::new(".morrow/deleted")));
        assert!(copy_excluded(Path::new(".morrow/whoop-disclosure.jsonl")));
        assert!(copy_excluded(Path::new(".morrow/whoop-disclosure-anchor.json")));
        assert!(copy_excluded(Path::new(".morrow/recent.json")));
        assert!(copy_excluded(Path::new(".morrow/calendars.json")));
        assert!(!copy_excluded(Path::new(".morrow/workspace.json")));
        assert!(!copy_excluded(Path::new("Notes/history")));
        assert!(!copy_excluded(Path::new("Notes/.trash")));
    }

    // one test for the dialog slot: it is process-global, so the cases run
    // in sequence here rather than racing other tests for it
    #[test]
    fn select_needs_the_dialog_slot_or_a_recent_entry() {
        let recent = vec![("/notes/real-vault".to_string(), 1.0)];
        // nothing picked, not recent: refused, however plausible the path
        note_choose(None);
        assert!(!select_authorized(Path::new("/home/user/.ssh"), &recent));
        assert!(!select_authorized(Path::new("/home/user/Library"), &recent));
        assert!(!authorized_by_slot(Path::new("/home/user/Library")));
        // recent entries stay switchable without the dialog
        assert!(select_authorized(Path::new("/notes/real-vault"), &recent));
        assert!(select_authorized(Path::new("/notes/real-vault/"), &recent));
        // the picked folder is authorized, other folders are not, and
        // peeking (prepare_copy) does not spend the slot
        note_choose(Some(PathBuf::from("/notes/picked")));
        assert!(authorized_by_slot(Path::new("/notes/picked")));
        assert!(authorized_by_slot(Path::new("/notes/picked/")));
        assert!(select_authorized(Path::new("/notes/picked"), &recent));
        assert!(!select_authorized(Path::new("/notes/other"), &recent));
        assert!(!authorized_by_slot(Path::new("/notes/picked/../other")));
        // spent on a successful select, and cleared by cancelling the dialog
        clear_slot();
        assert!(!select_authorized(Path::new("/notes/picked"), &recent));
        note_choose(Some(PathBuf::from("/notes/picked")));
        note_choose(None);
        assert!(!authorized_by_slot(Path::new("/notes/picked")));
    }

    // a planted link inside the vault must not read, write, delete or
    // serve anything outside it, while ordinary vault files keep working
    #[cfg(unix)]
    #[test]
    fn links_out_of_the_vault_are_refused() {
        let base = std::env::temp_dir().join(format!("morrow-vault-link-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let vault = base.join("vault");
        let outside = base.join("outside");
        fs::create_dir_all(&vault).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret.md"), "outside secret").unwrap();
        fs::write(outside.join(".DS_Store"), "junk").unwrap();
        fs::write(vault.join("note.md"), "inside").unwrap();
        std::os::unix::fs::symlink(&outside, vault.join("link")).unwrap();
        std::os::unix::fs::symlink(&outside, vault.join(".morrow")).unwrap();
        // final-component links: straight at an outside file, dangling, and
        // at a file inside the vault (all refused for writes, see below)
        std::os::unix::fs::symlink(outside.join("secret.md"), vault.join("evil.md")).unwrap();
        std::os::unix::fs::symlink(outside.join("missing.md"), vault.join("dangling.md")).unwrap();
        std::os::unix::fs::symlink(vault.join("note.md"), vault.join("inside-link.md")).unwrap();

        open(&vault.to_string_lossy(), |_| {}).unwrap();
        // reads and the file protocol refuse the link
        assert!(read_text("link/secret.md").is_err());
        assert!(read_bytes("link/secret.md").is_none());
        // patrol 1732 P2: the bounded prefix read keeps the same
        // link refusal and never returns more than asked (or the cap)
        assert!(read_bytes_prefix("link/secret.md", 4).is_none());
        assert_eq!(read_bytes_prefix("note.md", 3).unwrap(), b"ins");
        assert_eq!(read_bytes_prefix("note.md", usize::MAX).unwrap(), b"inside");
        assert!(read_bytes_prefix("missing.md", 4).is_none());
        assert!(file_path("link/secret.md").is_none());
        assert!(list("link").is_err());
        assert_eq!(read_text("note.md").unwrap().as_deref(), Some("inside"));
        assert!(file_path("note.md").is_some());
        // write through the link fails without leaking current contents
        let write = apply(json!([
            { "op": "write", "path": "link/secret.md", "text": "pwned", "expect": null }
        ]));
        assert_eq!(write[0]["ok"], json!(false));
        assert!(write[0].get("current").is_none());
        // delete through a planted .morrow link and rmdir of the link
        // itself are refused; the outside files survive
        let delete = apply(json!([{ "op": "delete", "path": ".morrow/secret.md" }]));
        assert_eq!(delete[0]["ok"], json!(false));
        let rmdir = apply(json!([{ "op": "rmdir", "path": "link" }]));
        assert_eq!(rmdir[0]["ok"], json!(false));
        assert_eq!(
            fs::read_to_string(outside.join("secret.md")).unwrap(),
            "outside secret"
        );
        assert!(outside.join(".DS_Store").exists());
        // a final-component link is refused outright: the conflict check
        // must not read through it and hand the outside contents back as
        // `current`, and a blind write must not silently replace the link
        for write in [
            json!([{ "op": "write", "path": "evil.md", "text": "pwned", "expect": null }]),
            json!([{ "op": "write", "path": "evil.md", "text": "pwned" }]),
            json!([{ "op": "write", "path": "dangling.md", "text": "pwned", "expect": null }]),
            json!([{ "op": "write", "path": "inside-link.md", "text": "pwned", "expect": "inside" }]),
        ] {
            let write = apply(write);
            assert_eq!(write[0]["ok"], json!(false));
            assert!(write[0].get("current").is_none());
            assert!(!write[0].to_string().contains("outside secret"));
        }
        // the same refusal at the other write entry points sharing the path
        assert!(write_synced("evil.md", "aGk=", None).is_err());
        assert!(replace_file("evil.md", b"pwned").is_err());
        assert_eq!(
            fs::read_to_string(outside.join("secret.md")).unwrap(),
            "outside secret"
        );
        assert!(!outside.join("missing.md").exists());
        for link in ["evil.md", "dangling.md", "inside-link.md"] {
            assert!(
                fs::symlink_metadata(vault.join(link))
                    .unwrap()
                    .file_type()
                    .is_symlink(),
                "{link} must survive as a link"
            );
        }
        // ordinary writes still land, including over a real existing file
        let ok = apply(json!([{ "op": "write", "path": "new.md", "text": "hi" }]));
        assert_eq!(ok[0]["ok"], json!(true));
        let ok = apply(json!([
            { "op": "write", "path": "note.md", "text": "inside2", "expect": "inside" }
        ]));
        assert_eq!(ok[0]["ok"], json!(true));
        assert_eq!(fs::read_to_string(vault.join("note.md")).unwrap(), "inside2");
        // patrol 1452 B2: missing is None/empty, a plain file where a
        // directory belongs is an error on both bridge reads
        assert_eq!(read_text("missing.md").unwrap(), None);
        assert!(list("missing-dir").unwrap().is_empty());
        fs::write(vault.join("plain"), "not a directory").unwrap();
        assert!(read_text("plain/history.json").is_err());
        assert!(list("plain").is_err());
        close();
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn ops_keep_undefined_and_null_apart() {
        let missing: VaultOp =
            serde_json::from_value(json!({ "op": "write", "path": "a.md", "text": "" })).unwrap();
        let null: VaultOp = serde_json::from_value(
            json!({ "op": "write", "path": "a.md", "text": "", "expect": null }),
        )
        .unwrap();
        assert!(matches!(missing, VaultOp::Write { expect: None, .. }));
        assert!(matches!(
            null,
            VaultOp::Write {
                expect: Some(None),
                ..
            }
        ));
    }
}
