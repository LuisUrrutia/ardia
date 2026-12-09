use std::collections::{BTreeSet, HashMap, VecDeque};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use ardia_state::BrowserState;
use ardia_state::windows::WindowKind;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const JOURNAL_FILE: &str = "event-journal.jsonl";
pub const MAX_JOURNAL_EVENTS: usize = 10_000;
pub const MAX_JOURNAL_FILE_BYTES: u64 = 8 * 1024 * 1024;
pub const DEFAULT_SINCE_LIMIT: usize = 500;
pub const MAX_SINCE_LIMIT: usize = 2_000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEvent {
    pub seq: u64,
    pub at_ms: u64,
    #[serde(rename = "type")]
    pub kind: String,
    pub payload: Value,
}

#[derive(Default)]
struct DiffState {
    last: Option<Arc<BrowserState>>,
    tab_urls: HashMap<String, String>,
    history_counts: HashMap<String, usize>,
    history_urls: HashMap<String, BTreeSet<String>>,
    profiles: BTreeSet<String>,
}

struct Inner {
    path: Option<PathBuf>,
    next_seq: u64,
    earliest_seq: u64,
    events: VecDeque<JournalEvent>,
    diff: DiffState,
}

pub struct EventJournal {
    inner: Mutex<Inner>,
}

fn non_private_window(state: &BrowserState, window: &ardia_state::WindowId) -> bool {
    state.window(window.as_str()).is_some_and(|listed| {
        let private = listed.kind == WindowKind::Incognito || listed.profile_id.is_incognito();
        !private && matches!(listed.kind, WindowKind::Main | WindowKind::LittleArdia)
    })
}

#[cfg(unix)]
fn set_private_file(path: &Path) {
    use std::os::unix::fs::PermissionsExt as _;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn set_private_file(_path: &Path) {}

#[cfg(unix)]
fn set_private_dir(path: &Path) {
    use std::os::unix::fs::PermissionsExt as _;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
}

#[cfg(not(unix))]
fn set_private_dir(_path: &Path) {}

impl EventJournal {
    pub fn open(data_dir: &Path, persist: bool) -> Self {
        let path = persist.then(|| {
            data_dir
                .join(super::grants::GRANTS_FOLDER)
                .join(JOURNAL_FILE)
        });
        let mut events = VecDeque::new();
        let mut next_seq = 1u64;
        if let Some(path) = path.as_ref()
            && let Ok(text) =
                crate::plugins::folders::read_regular_capped(path, MAX_JOURNAL_FILE_BYTES)
        {
            for line in text.lines() {
                if let Ok(entry) = serde_json::from_str::<JournalEvent>(line) {
                    next_seq = next_seq.max(entry.seq.saturating_add(1));
                    if events.len() >= MAX_JOURNAL_EVENTS {
                        events.pop_front();
                    }
                    events.push_back(entry);
                }
            }
        }
        let earliest_seq = events.front().map_or(next_seq, |e| e.seq);
        Self {
            inner: Mutex::new(Inner {
                path,
                next_seq,
                earliest_seq,
                events,
                diff: DiffState::default(),
            }),
        }
    }

    pub fn in_memory() -> Self {
        Self {
            inner: Mutex::new(Inner {
                path: None,
                next_seq: 1,
                earliest_seq: 1,
                events: VecDeque::new(),
                diff: DiffState::default(),
            }),
        }
    }

    pub fn prime(&self, state: &Arc<BrowserState>) {
        let mut inner = self.inner.lock();
        prime_diff(&mut inner.diff, state);
    }

    pub fn latest_cursor(&self) -> u64 {
        self.inner.lock().next_seq.saturating_sub(1)
    }

    pub fn record(&self, kind: &str, payload: Value) -> u64 {
        let mut inner = self.inner.lock();
        let entry = push_event(&mut inner, kind, payload);
        persist_batch(&inner, std::slice::from_ref(&entry));
        entry.seq
    }

    pub fn observe(&self, state: &Arc<BrowserState>) -> Vec<String> {
        let mut inner = self.inner.lock();
        let Some(previous) = inner.diff.last.replace(Arc::clone(state)) else {
            prime_diff(&mut inner.diff, state);
            return Vec::new();
        };
        let mut produced: Vec<(&'static str, Value)> = Vec::new();
        let mut deleted_profiles = Vec::new();
        let mut purged_profiles: BTreeSet<String> = BTreeSet::new();
        let mut topics: Vec<&'static str> = Vec::new();
        let mut changed_tabs = Vec::new();
        let mut removed_tabs = Vec::new();
        if !Arc::ptr_eq(&previous.tabs, &state.tabs) {
            let mut next_urls = HashMap::with_capacity(state.tabs.len());
            for (id, tab) in state.tabs.iter() {
                if !non_private_window(state, &tab.window_id) {
                    continue;
                }
                let tab_id = id.to_string();
                next_urls.insert(tab_id.clone(), tab.url.clone());
                if previous
                    .tabs
                    .get(id)
                    .is_none_or(|old| !Arc::ptr_eq(old, tab))
                {
                    changed_tabs.push(tab_id.clone());
                    let prev_url = inner.diff.tab_urls.get(&tab_id).map(String::as_str);
                    if prev_url != Some(tab.url.as_str()) && !tab.url.is_empty() {
                        produced.push((
                            "navigation",
                            json!({
                                "tabId": tab_id,
                                "windowId": tab.window_id.to_string(),
                                "profileId": tab.profile_id.to_string(),
                                "url": tab.url,
                                "title": tab.custom_title.as_deref().unwrap_or(tab.title.as_str()),
                            }),
                        ));
                    }
                }
            }
            for (id, old) in previous.tabs.iter() {
                if non_private_window(&previous, &old.window_id) && !state.tabs.contains_key(id) {
                    removed_tabs.push(id.to_string());
                }
            }
            inner.diff.tab_urls = next_urls;
            if !changed_tabs.is_empty() || !removed_tabs.is_empty() {
                topics.push("tabs");
            }
        }
        let mut changed_windows = Vec::new();
        if !Arc::ptr_eq(&previous.windows, &state.windows)
            || !Arc::ptr_eq(&previous.window_order, &state.window_order)
            || !Arc::ptr_eq(&previous.focus_order, &state.focus_order)
        {
            for (id, window) in state.windows.iter() {
                if !non_private_window(state, id) {
                    continue;
                }
                if previous
                    .windows
                    .get(id)
                    .is_none_or(|old| !Arc::ptr_eq(old, window))
                {
                    changed_windows.push(id.to_string());
                }
            }
            topics.push("windows");
        }
        let groups_changed = !Arc::ptr_eq(&previous.groups, &state.groups);
        if groups_changed {
            topics.push("groups");
        }
        let splits_changed = !Arc::ptr_eq(&previous.splits, &state.splits);
        if splits_changed {
            topics.push("splits");
        }
        let profiles_changed = !Arc::ptr_eq(&previous.profiles, &state.profiles)
            || !Arc::ptr_eq(&previous.profile_order, &state.profile_order);
        if profiles_changed {
            topics.push("profiles");
        }
        let settings_changed = !Arc::ptr_eq(&previous.settings, &state.settings);
        if settings_changed {
            topics.push("settings");
        }
        let history_changed = !Arc::ptr_eq(&previous.history, &state.history);
        if history_changed {
            topics.push("history");
        }
        let bookmarks_changed = !Arc::ptr_eq(&previous.bookmarks, &state.bookmarks);
        if bookmarks_changed {
            topics.push("bookmarks");
        }
        let downloads_changed = !Arc::ptr_eq(&previous.downloads, &state.downloads);
        if downloads_changed {
            topics.push("downloads");
        }
        let closed_changed = !Arc::ptr_eq(&previous.closed, &state.closed);
        if closed_changed {
            topics.push("closed");
        }
        if !topics.is_empty() {
            produced.push((
                "changed",
                json!({
                    "topics": topics,
                    "changedTabs": changed_tabs,
                    "removedTabs": removed_tabs,
                    "changedWindows": changed_windows,
                    "groupsChanged": groups_changed,
                    "splitsChanged": splits_changed,
                    "profilesChanged": profiles_changed,
                    "settingsChanged": settings_changed,
                    "historyChanged": history_changed,
                    "bookmarksChanged": bookmarks_changed,
                    "downloadsChanged": downloads_changed,
                    "closedChanged": closed_changed,
                }),
            ));
        }
        if history_changed {
            let mut next_urls: HashMap<String, BTreeSet<String>> =
                HashMap::with_capacity(state.history.len());
            for (profile, history) in state.history.iter() {
                let before = inner.diff.history_counts.get(profile).copied().unwrap_or(0);
                let now = history.len();
                let urls: BTreeSet<String> =
                    history.entries().map(|entry| entry.url.clone()).collect();
                let removed_any = inner
                    .diff
                    .history_urls
                    .get(profile)
                    .is_some_and(|prev| prev.iter().any(|url| !urls.contains(url)));
                if now < before || removed_any {
                    purged_profiles.insert(profile.clone());
                    produced.push((
                        "historyDeleted",
                        json!({
                            "profile": profile,
                            "beforeCount": before,
                            "afterCount": now,
                            "cleared": now == 0,
                        }),
                    ));
                }
                next_urls.insert(profile.clone(), urls);
            }
            for (profile, before) in &inner.diff.history_counts {
                if *before > 0 && !state.history.contains_key(profile) {
                    purged_profiles.insert(profile.clone());
                    produced.push((
                        "historyDeleted",
                        json!({
                            "profile": profile,
                            "beforeCount": before,
                            "afterCount": 0,
                            "cleared": true,
                        }),
                    ));
                }
            }
            inner.diff.history_counts = state
                .history
                .iter()
                .map(|(profile, history)| (profile.clone(), history.len()))
                .collect();
            inner.diff.history_urls = next_urls;
        }
        if profiles_changed {
            let current: BTreeSet<String> = state
                .profiles
                .keys()
                .filter(|id| !id.is_incognito())
                .map(|id| id.to_string())
                .collect();
            for removed in inner.diff.profiles.difference(&current) {
                deleted_profiles.push(removed.clone());
                purged_profiles.insert(removed.clone());
                produced.push(("profileDeleted", json!({ "profileId": removed })));
            }
            inner.diff.profiles = current;
        }
        let purged = if !purged_profiles.is_empty() {
            purge_navigations(&mut inner, &purged_profiles)
        } else {
            false
        };
        if !produced.is_empty() {
            let mut appended = Vec::with_capacity(produced.len());
            for (kind, payload) in produced {
                appended.push(push_event(&mut inner, kind, payload));
            }
            if purged {
                rewrite_journal(&inner);
            } else {
                persist_batch(&inner, &appended);
            }
        } else if purged {
            rewrite_journal(&inner);
        }
        deleted_profiles
    }

    pub fn since(&self, cursor: u64, limit: usize, types: Option<&BTreeSet<String>>) -> Value {
        let inner = self.inner.lock();
        let limit = limit.clamp(1, MAX_SINCE_LIMIT);
        let latest = inner.next_seq.saturating_sub(1);
        let truncated = cursor > 0 && inner.earliest_seq > cursor.saturating_add(1);
        let mut events = Vec::new();
        let mut next_cursor = cursor;
        for entry in &inner.events {
            if entry.seq <= cursor {
                continue;
            }
            if let Some(allowed) = types
                && !allowed.contains(&entry.kind)
            {
                next_cursor = entry.seq;
                continue;
            }
            next_cursor = entry.seq;
            events.push(serde_json::to_value(entry).unwrap_or(Value::Null));
            if events.len() >= limit {
                break;
            }
        }
        if events.is_empty() && next_cursor < latest {
            next_cursor = latest;
        }
        json!({
            "events": events,
            "nextCursor": next_cursor,
            "latestCursor": latest,
            "truncated": truncated,
        })
    }
}

fn prime_diff(diff: &mut DiffState, state: &Arc<BrowserState>) {
    diff.tab_urls = state
        .tabs
        .iter()
        .filter(|(_, tab)| non_private_window(state, &tab.window_id))
        .map(|(id, tab)| (id.to_string(), tab.url.clone()))
        .collect();
    diff.history_counts = state
        .history
        .iter()
        .map(|(profile, history)| (profile.clone(), history.len()))
        .collect();
    diff.history_urls = state
        .history
        .iter()
        .map(|(profile, history)| {
            (
                profile.clone(),
                history.entries().map(|entry| entry.url.clone()).collect(),
            )
        })
        .collect();
    diff.profiles = state
        .profiles
        .keys()
        .filter(|id| !id.is_incognito())
        .map(|id| id.to_string())
        .collect();
    diff.last = Some(Arc::clone(state));
}

fn push_event(inner: &mut Inner, kind: &str, payload: Value) -> JournalEvent {
    let seq = inner.next_seq;
    inner.next_seq = inner.next_seq.saturating_add(1);
    let entry = JournalEvent {
        seq,
        at_ms: ardia_shell::diagnostics::now_ms(),
        kind: kind.to_owned(),
        payload,
    };
    if inner.events.len() >= MAX_JOURNAL_EVENTS {
        inner.events.pop_front();
    }
    inner.events.push_back(entry.clone());
    if let Some(first) = inner.events.front() {
        inner.earliest_seq = first.seq;
    }
    entry
}

fn purge_navigations(inner: &mut Inner, profiles: &BTreeSet<String>) -> bool {
    let before = inner.events.len();
    inner.events.retain(|entry| {
        if entry.kind != "navigation" {
            return true;
        }
        let profile = entry
            .payload
            .get("profileId")
            .and_then(Value::as_str)
            .unwrap_or("");
        !profiles.contains(profile)
    });
    if inner.events.len() == before {
        return false;
    }
    inner.earliest_seq = inner.events.front().map_or(inner.next_seq, |e| e.seq);
    true
}

fn rewrite_journal(inner: &Inner) {
    let Some(path) = inner.path.as_ref() else {
        return;
    };
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return;
        }
        set_private_dir(parent);
    }
    let staged = path.with_extension("jsonl.tmp");
    if let Ok(mut file) = std::fs::File::create(&staged) {
        set_private_file(&staged);
        let mut ok = true;
        for entry in &inner.events {
            if let Ok(line) = serde_json::to_string(entry)
                && writeln!(file, "{line}").is_err()
            {
                ok = false;
                break;
            }
        }
        if ok {
            let _ = std::fs::rename(&staged, path);
        } else {
            let _ = std::fs::remove_file(&staged);
        }
    }
}

fn persist_batch(inner: &Inner, batch: &[JournalEvent]) {
    let Some(path) = inner.path.as_ref() else {
        return;
    };
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return;
        }
        set_private_dir(parent);
    }
    let needs_compact =
        std::fs::metadata(path).is_ok_and(|meta| meta.len() >= MAX_JOURNAL_FILE_BYTES);
    if needs_compact {
        let keep = inner.events.len() / 2;
        let skip = inner.events.len().saturating_sub(keep.max(1));
        let staged = path.with_extension("jsonl.tmp");
        if let Ok(mut file) = std::fs::File::create(&staged) {
            set_private_file(&staged);
            let mut ok = true;
            for entry in inner.events.iter().skip(skip) {
                if let Ok(line) = serde_json::to_string(entry)
                    && writeln!(file, "{line}").is_err()
                {
                    ok = false;
                    break;
                }
            }
            if ok {
                let _ = std::fs::rename(&staged, path);
            } else {
                let _ = std::fs::remove_file(&staged);
            }
        }
        return;
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        set_private_file(path);
        for entry in batch {
            if let Ok(line) = serde_json::to_string(entry) {
                let _ = writeln!(file, "{line}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durable_journal_persists_across_reopen_and_serves_cursor_catchup() {
        let dir = tempfile::tempdir().unwrap();
        let journal = EventJournal::open(dir.path(), true);
        let first = journal.record("navigation", json!({ "url": "https://a.example" }));
        let second = journal.record("changed", json!({ "topics": ["tabs"] }));
        let third = journal.record(
            "historyDeleted",
            json!({ "profile": "p1", "cleared": true }),
        );
        assert_eq!((first, second, third), (1, 2, 3));

        let reopened = EventJournal::open(dir.path(), true);
        assert_eq!(reopened.latest_cursor(), 3);
        let caught_up = reopened.since(1, 10, None);
        assert_eq!(caught_up["nextCursor"], json!(3));
        assert_eq!(caught_up["truncated"], json!(false));
        let events = caught_up["events"].as_array().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["type"], json!("changed"));
        assert_eq!(events[1]["type"], json!("historyDeleted"));

        let fourth = reopened.record("navigation", json!({ "url": "https://b.example" }));
        assert_eq!(fourth, 4);
        let mut only_nav = BTreeSet::new();
        only_nav.insert("navigation".to_owned());
        let filtered = reopened.since(0, 10, Some(&only_nav));
        assert_eq!(filtered["events"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn clearing_history_purges_prior_navigations_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let journal = EventJournal::open(dir.path(), true);
        let store = ardia_state::BrowserStore::in_memory(
            ardia_state::BrowserState::default(),
            ardia_state::IdGen::with_launch("journal"),
        );
        let profile = ardia_state::ProfileId::new("p1");
        store
            .dispatch(ardia_state::Action::CreateProfileAs {
                id: profile.clone(),
                name: "Default".into(),
                color: None,
                icon: None,
            })
            .unwrap();
        let window = store
            .dispatch(ardia_state::Action::OpenWindow {
                kind: ardia_state::windows::WindowKind::Main,
                profile: Some(profile.clone()),
                url: None,
                frame: None,
            })
            .unwrap()
            .window
            .unwrap();
        let tab = store
            .dispatch(ardia_state::Action::NewTab {
                window,
                tab: ardia_state::actions::NewTab {
                    url: Some("https://keep.example".into()),
                    ..ardia_state::actions::NewTab::default()
                },
            })
            .unwrap()
            .tab
            .unwrap();
        store
            .dispatch(ardia_state::Action::RecordVisit {
                profile: profile.clone(),
                url: "https://secret.example".into(),
                title: "Secret".into(),
                favicon: None,
            })
            .unwrap();
        journal.prime(&store.snapshot());
        store
            .dispatch(ardia_state::Action::Navigate {
                tab,
                input: "https://secret.example".into(),
            })
            .unwrap();
        journal.observe(&store.snapshot());
        store
            .dispatch(ardia_state::Action::ClearHistory {
                profile,
                since: None,
                until: i64::MAX,
            })
            .unwrap();
        journal.observe(&store.snapshot());

        let reopened = EventJournal::open(dir.path(), true);
        let all = reopened.since(0, 50, None);
        let events = all["events"].as_array().unwrap();
        assert!(
            events
                .iter()
                .all(|event| event["type"] != json!("navigation")),
            "navigations for cleared profile must be purged: {events:?}"
        );
        assert!(
            events
                .iter()
                .any(|event| event["type"] == json!("historyDeleted")),
            "deletion event stays recorded: {events:?}"
        );
    }

    #[test]
    fn removing_a_single_history_entry_purges_prior_navigations_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let journal = EventJournal::open(dir.path(), true);
        let store = ardia_state::BrowserStore::in_memory(
            ardia_state::BrowserState::default(),
            ardia_state::IdGen::with_launch("journal-single"),
        );
        let profile = ardia_state::ProfileId::new("p1");
        store
            .dispatch(ardia_state::Action::CreateProfileAs {
                id: profile.clone(),
                name: "Default".into(),
                color: None,
                icon: None,
            })
            .unwrap();
        let window = store
            .dispatch(ardia_state::Action::OpenWindow {
                kind: ardia_state::windows::WindowKind::Main,
                profile: Some(profile.clone()),
                url: None,
                frame: None,
            })
            .unwrap()
            .window
            .unwrap();
        let tab = store
            .dispatch(ardia_state::Action::NewTab {
                window,
                tab: ardia_state::actions::NewTab {
                    url: Some("https://keep.example".into()),
                    ..ardia_state::actions::NewTab::default()
                },
            })
            .unwrap()
            .tab
            .unwrap();
        store
            .dispatch(ardia_state::Action::RecordVisit {
                profile: profile.clone(),
                url: "https://keep.example".into(),
                title: "Keep".into(),
                favicon: None,
            })
            .unwrap();
        store
            .dispatch(ardia_state::Action::RecordVisit {
                profile: profile.clone(),
                url: "https://secret.example".into(),
                title: "Secret".into(),
                favicon: None,
            })
            .unwrap();
        journal.prime(&store.snapshot());
        store
            .dispatch(ardia_state::Action::Navigate {
                tab,
                input: "https://secret.example".into(),
            })
            .unwrap();
        journal.observe(&store.snapshot());
        store
            .dispatch(ardia_state::Action::RemoveHistory {
                profile,
                url: "https://secret.example".into(),
            })
            .unwrap();
        journal.observe(&store.snapshot());

        let reopened = EventJournal::open(dir.path(), true);
        let all = reopened.since(0, 50, None);
        let events = all["events"].as_array().unwrap();
        assert!(
            events
                .iter()
                .all(|event| event["type"] != json!("navigation")),
            "navigations must be purged even on partial history deletion: {events:?}"
        );
        assert!(
            events.iter().any(|event| {
                event["type"] == json!("historyDeleted")
                    && event["payload"]["cleared"] == json!(false)
            }),
            "partial historyDeleted event should stay recorded: {events:?}"
        );
    }
}
