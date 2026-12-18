//! Incremental updates from the OSM replication diffs (replication.ts, issue #416): raw Overpass
//! caches bootstrapped from a full download are brought up to date with the .osc change files
//! that planet.osm.org publishes every hour and every day. A full Overpass download only happens
//! through the explicit `--redownload` flag: the diffs must be able to recompute the latest
//! state, and a drift bug is fixed by re-bootstrapping manually instead of silently re-downloading.

use std::collections::{BTreeMap, HashMap};
use std::sync::{LazyLock, Mutex};

use crate::download::{client, post_overpass_with_retries, USER_AGENT};
use crate::osc::{apply_osc, parse_osc_reader, ElementIndex, OscChanges, OscElement};
use crate::types::{el_version, Obj, OverpassData};
use crate::util::{now_ms, parse_iso_ms, run_pool};

const PLANET_REPLICATION: &str = "https://planet.osm.org/replication";
/// Full Overpass refreshes happen manually when the cached snapshot is older than this (issue #416)
const MAX_DIFF_AGE_DAYS: i64 = 31;
/// Hourly diffs for fresh caches, daily ones beyond that
const HOUR_DIFF_WINDOW_HOURS: f64 = 72.0;
const MAX_DIFF_FILES: [usize; 2] = [96, 40]; // [hour, day]
/// The .osc files come from planet.osm.org (static files, not Overpass), so they download in
/// parallel; the Overpass refetch queries themselves run strictly one at a time (issue #285).
const DIFF_DOWNLOADS_IN_PARALLEL: usize = 4;
const DIFF_ATTEMPTS: usize = 3;
const REFETCH_IDS_PER_QUERY: usize = 2500;

/// Error that retrying cannot fix: the cache is missing, invalid, or beyond the replication window
#[derive(Debug)]
pub struct PermanentDiffError(pub String);

impl std::fmt::Display for PermanentDiffError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for PermanentDiffError {}

#[derive(Clone, Copy)]
enum Level {
    Hour,
    Day,
}

impl Level {
    fn name(self) -> &'static str {
        match self {
            Level::Hour => "hour",
            Level::Day => "day",
        }
    }
    fn interval_ms(self) -> i64 {
        match self {
            Level::Hour => 3_600_000,
            Level::Day => 86_400_000,
        }
    }
    fn max_files(self) -> usize {
        match self {
            Level::Hour => MAX_DIFF_FILES[0],
            Level::Day => MAX_DIFF_FILES[1],
        }
    }
}

/// Replication sequences are stored nine digits at a time: 5729167 lives in 005/729/167
fn replication_path(seq: i64) -> String {
    format!("{:03}/{:03}/{:03}", seq / 1_000_000, (seq / 1_000) % 1_000, seq % 1_000)
}

#[derive(Clone)]
struct DiffState {
    seq: i64,
    timestamp: i64,
    iso: String,
}


fn state_memo() -> &'static Mutex<HashMap<String, DiffState>> {
    static MEMO: LazyLock<Mutex<HashMap<String, DiffState>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
    &MEMO
}

fn fetch_state(level: Level, seq: Option<i64>) -> Result<DiffState, String> {
    let key = format!("{}/{}", level.name(), seq.map(|s| s.to_string()).unwrap_or_else(|| "latest".into()));
    if let Some(state) = state_memo().lock().unwrap().get(&key).cloned() {
        return Ok(state);
    }
    let url = match seq {
        None => format!("{PLANET_REPLICATION}/{}/state.txt", level.name()),
        Some(seq) => format!("{PLANET_REPLICATION}/{}/{}.state.txt", level.name(), replication_path(seq)),
    };
    let response = client()
        .get(&url)
        .header("User-Agent", USER_AGENT)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?;
    let text = response.text().map_err(|e| e.to_string())?;
    let sequence = text.lines().find_map(|l| {
        l.strip_prefix("seq=")
            .or_else(|| l.strip_prefix("sequenceNumber="))
            .and_then(|v| v.trim().parse::<i64>().ok())
    });
    let iso = text.lines().find_map(|l| l.strip_prefix("timestamp=")).map(|v| v.replace('\\', "").trim().to_string());
    let timestamp = iso.as_deref().and_then(parse_iso_ms);
    match (sequence, timestamp, iso) {
        (Some(seq), Some(timestamp), Some(iso)) => {
            let state = DiffState { seq, timestamp, iso };
            state_memo().lock().unwrap().insert(key, state.clone());
            Ok(state)
        }
        _ => Err(format!("unrecognized replication state: {url}")),
    }
}

pub struct DiffWindow {
    level: Level,
    /// First sequence to apply, and how many there are
    first: i64,
    count: usize,
    /// ISO timestamp of the newest available diff, the data time the cache reaches when applied
    timestamp: String,
}

/// Finds the replication diffs covering the time since `from_ms` (replication.ts diffWindow).
fn diff_window(from_ms: i64) -> Result<DiffWindow, PermanentDiffError> {
    let level = if (now_ms() - from_ms) as f64 / 3.6e6 <= HOUR_DIFF_WINDOW_HOURS { Level::Hour } else { Level::Day };
    let interval = level.interval_ms() as f64;
    let latest = fetch_state(level, None).map_err(|e| PermanentDiffError(e.to_string()))?;
    let age_days = (latest.timestamp - from_ms) as f64 / 86.4e6;
    if age_days > MAX_DIFF_AGE_DAYS as f64 {
        return Err(PermanentDiffError(format!(
            "snapshot is {} days old, beyond the {MAX_DIFF_AGE_DAYS}-day replication window",
            age_days.round() as i64
        )));
    }
    if latest.timestamp <= from_ms {
        return Ok(DiffWindow { level, first: latest.seq, count: 0, timestamp: latest.iso });
    }
    // Walk from an estimate to the first diff whose period ends after the snapshot
    let mut seq = std::cmp::max(1, latest.seq - ((latest.timestamp - from_ms) as f64 / interval).ceil() as i64 - 2);
    for _ in 0..12 {
        let state = fetch_state(level, Some(seq)).map_err(|e| PermanentDiffError(e.to_string()))?;
        if state.timestamp <= from_ms {
            if seq >= latest.seq {
                break;
            }
            seq += 1;
            continue;
        }
        if seq == 1 {
            break;
        }
        let previous = std::cmp::max(1, seq - std::cmp::max(1, ((state.timestamp - from_ms) as f64 / interval).ceil() as i64));
        if previous == seq {
            break;
        }
        seq = previous;
    }
    while seq < latest.seq {
        let state = fetch_state(level, Some(seq)).map_err(|e| PermanentDiffError(e.to_string()))?;
        if state.timestamp > from_ms {
            break;
        }
        seq += 1;
    }
    let count = (latest.seq - seq + 1) as usize;
    if count > level.max_files() {
        return Err(PermanentDiffError(format!(
            "{} {} diffs to apply, more than the cap of {}",
            count,
            level.name(),
            level.max_files()
        )));
    }
    Ok(DiffWindow { level, first: seq, count, timestamp: latest.iso })
}

fn diff_memo() -> &'static Mutex<HashMap<String, OscChanges>> {
    static MEMO: LazyLock<Mutex<HashMap<String, OscChanges>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
    &MEMO
}

/// Explicit-id re-fetch responses by query text, shared within one build run (issue #687): every
/// zone cache of a split download applies the same worldwide diffs, so all their re-fetch queries
/// carry the same ids — without the memo each of the ~200 zones ran its own Overpass query per
/// build, exhausting the overpass.ch free plan. The first zone fills the memo, the other ones
/// reuse it.
fn refetch_memo() -> &'static Mutex<HashMap<String, Obj>> {
    static MEMO: LazyLock<Mutex<HashMap<String, Obj>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
    &MEMO
}

/// Cap on the memoized re-fetch responses: they carry the full geometry of the re-fetched
/// elements, and an unbounded memo on a mass-import day could outrun the CI runner's memory.
const REFETCH_MEMO_MAX_ENTRIES: usize = 16;

/// Runs one Overpass re-fetch query through `fetch`, reusing the response of an identical earlier
/// query of the same build run. Failures are not memoized: the next caller retries.
pub(crate) fn memoized_refetch(query: &str, fetch: impl FnOnce() -> Result<Obj, String>) -> Result<Obj, String> {
    if let Some(data) = refetch_memo().lock().unwrap().get(query) {
        return Ok(data.clone());
    }
    let data = fetch()?;
    let mut memo = refetch_memo().lock().unwrap();
    if memo.len() < REFETCH_MEMO_MAX_ENTRIES {
        memo.insert(query.to_string(), data.clone());
    }
    Ok(data)
}

/// Downloads and parses one replication diff, keeping only the created/modified elements matching
/// `selector` (the diffs hold the whole planet's edits, and are shared between caches using the
/// same selector through `filter_key`). Deletions are kept whole and pruned by id on application.
fn diff_changes(level: Level, seq: i64, filter_key: &str, selector: &(dyn Fn(&BTreeMap<String, String>) -> bool + Sync)) -> Result<OscChanges, String> {
    let key = format!("{}/{}/{}", level.name(), seq, filter_key);
    if let Some(changes) = diff_memo().lock().unwrap().get(&key).cloned() {
        return Ok(changes);
    }
    let url = format!("{PLANET_REPLICATION}/{}/{}.osc.gz", level.name(), replication_path(seq));
    let mut error = String::new();
    for attempt in 0..DIFF_ATTEMPTS {
        let result = (|| -> Result<OscChanges, String> {
            let response = client()
                .get(&url)
                .header("User-Agent", USER_AGENT)
                .send()
                .and_then(|r| r.error_for_status())
                .map_err(|e| e.to_string())?;
            let bytes = response.bytes().map_err(|e| e.to_string())?;
            let parsed = parse_osc_reader(flate2::read::GzDecoder::new(&bytes[..]));
            let mut changes = OscChanges { create: Vec::new(), modify: Vec::new(), remove: parsed.remove };
            for el in parsed.create {
                if selector(&el.tags) {
                    changes.create.push(el);
                }
            }
            for el in parsed.modify {
                if selector(&el.tags) {
                    changes.modify.push(el);
                }
            }
            Ok(changes)
        })();
        match result {
            Ok(changes) => {
                diff_memo().lock().unwrap().insert(key, changes.clone());
                return Ok(changes);
            }
            Err(e) => {
                error = e;
                if attempt + 1 >= DIFF_ATTEMPTS {
                    break;
                }
                println!("warning: Failed to download the {} OSM diff {seq} ({error}), retrying", level.name());
                std::thread::sleep(std::time::Duration::from_secs(15));
            }
        }
    }
    Err(error)
}

/// Options of a diff update: the selector matches the tags of the elements the cache holds (its
/// Overpass query selectors), `out` is the Overpass output mode used to re-fetch the changed ways
/// and relations with their coordinates.
pub struct DiffUpdateOptions<'a> {
    pub selector: &'a (dyn Fn(&BTreeMap<String, String>) -> bool + Sync),
    pub filter_key: &'static str,
    pub out: &'static str,
    pub subject: &'a str,
}

///
/// Brings a raw Overpass cache up to date by applying the OSM replication diffs published since
/// its snapshot (issue #416): created and modified elements are re-fetched from Overpass with
/// their coordinates and fresh metadata (.osc files only carry node references), deleted elements
/// are pruned. The cache timestamp advances to the last applied diff, so the next run resumes
/// from there, and the whole update is atomic: nothing is written unless every diff was applied.
/// Throws a PermanentDiffError when the cache is missing, invalid, or too old to update.
pub fn update_cache_with_diffs(cache_path: &std::path::Path, options: &DiffUpdateOptions) -> Result<(), Box<dyn std::error::Error>> {
    let bytes = std::fs::read(cache_path).map_err(|_| PermanentDiffError(format!("no cache at {}", cache_path.display())))?;
    let mut data = OverpassData::parse(&bytes).map_err(|e| PermanentDiffError(format!("invalid cache at {}: {e}", cache_path.display())))?;
    drop(bytes);
    let from = data.timestamp_osm_base().unwrap_or("").to_string();
    let from_ms = parse_iso_ms(&from)
        .ok_or_else(|| PermanentDiffError(format!("cache at {} has no usable OSM timestamp", cache_path.display())))?;

    let window = diff_window(from_ms)?;
    if window.count == 0 {
        println!("{subject}: already up to date with the OSM replication diffs ({from})", subject = options.subject);
        return Ok(());
    }
    println!(
        "{subject}: applying {count} {level} OSM diffs ({from} → {timestamp})",
        subject = options.subject,
        count = window.count,
        level = window.level.name(),
        timestamp = window.timestamp
    );

    let sequences: Vec<i64> = (window.first..window.first + window.count as i64).collect();
    let selector = options.selector;
    let filter_key = options.filter_key;
    let level = window.level;
    run_pool(&sequences, DIFF_DOWNLOADS_IN_PARALLEL, |seq| {
        diff_changes(level, *seq, filter_key, selector).map(|_| ())
    })
    .map_err(|e| PermanentDiffError(e))?;

    // The elements are moved out of the parsed root instead of cloned: the raw caches are big, and
    // doubling their parsed values outruns the CI runner's memory
    let elements = match data.root.remove("elements") {
        Some(serde_json::Value::Array(elements)) => elements
            .into_iter()
            .filter_map(|element| match element {
                serde_json::Value::Object(element) => Some(element),
                _ => None,
            })
            .collect::<Vec<Obj>>(),
        _ => return Err(PermanentDiffError(format!("invalid cache at {}: no elements", cache_path.display())).into()),
    };
    let mut index = ElementIndex::new(elements);
    let mut refetch: BTreeMap<String, OscElement> = BTreeMap::new();
    for seq in &sequences {
        let changes = diff_changes(level, *seq, filter_key, selector).map_err(|e| PermanentDiffError(e))?;
        apply_osc(&mut index, &changes, selector, &mut refetch);
    }

    // One Overpass query per chunk re-fetches the changed elements with their geometry (cliffs) or
    // center (climbing): explicit id queries are cheap even for thousands of elements. The
    // responses are shared between the zone caches (issue #687): they all apply the same
    // worldwide diffs, so their re-fetch queries are identical and only the first one runs.
    let mut refetched = 0usize;
    let keys: Vec<&String> = refetch.keys().collect();
    for chunk in keys.chunks(REFETCH_IDS_PER_QUERY) {
        let mut selectors: [Vec<String>; 3] = [Vec::new(), Vec::new(), Vec::new()]; // node, way, relation
        for key in chunk {
            let Some((kind, id)) = key.split_once('/') else { continue };
            // Overpass only accepts positive ids: an .osc element without a parseable id cannot be
            // re-fetched, and sending it would fail the whole chunk query
            let Ok(id) = id.parse::<i64>() else {
                println!("warning: Skipping the changed element {key} without a usable id in the Overpass re-fetch");
                continue;
            };
            if id <= 0 {
                println!("warning: Skipping the changed element {key} without a usable id in the Overpass re-fetch");
                continue;
            }
            let slot = match kind {
                "node" => 0,
                "way" => 1,
                _ => 2,
            };
            selectors[slot].push(id.to_string());
        }
        let kinds = ["node", "way", "relation"];
        if selectors.iter().all(|ids| ids.is_empty()) {
            continue;
        }
        let query = format!(
            "[out:json][timeout:600];({};);out {out} meta;",
            selectors
                .iter()
                .zip(kinds)
                // The pair is (id list, kind): filtering on the kind string (always non-empty)
                // instead kept empty id lists in the query, which Overpass rejects with a 400
                .filter(|(ids, _)| !ids.is_empty())
                .map(|(ids, kind)| format!("{kind}(id:{})", ids.join(",")))
                .collect::<Vec<_>>()
                .join(";"),
            out = options.out
        );
        let data = match memoized_refetch(&query, || {
            post_overpass_with_retries(&format!("{} (changed elements)", options.subject), &query, true)
        }) {
            Ok(data) => data,
            Err(error) => {
                println!("warning: The failed Overpass re-fetch query: {query}");
                return Err(error.into());
            }
        };
        for el in OverpassData::from_object(data).elements() {
            let key = crate::types::el_key(&el);
            let newer = match index.get(&key) {
                Some(existing) => el_version(existing) <= el_version(&el),
                None => true,
            };
            if newer {
                index.insert_end(el);
                refetched += 1;
            }
        }
    }

    let mut root = data.root;
    let merged = index.into_elements();
    println!(
        "{subject}: cache updated to OSM data of {timestamp} ({} elements, {refetched} re-fetched from Overpass, {} pruned)",
        merged.len(),
        keys.len() - refetched,
        subject = options.subject,
        timestamp = window.timestamp
    );
    if let Some(osm3s) = root.get_mut("osm3s").and_then(|v| v.as_object_mut()) {
        osm3s.insert("timestamp_osm_base".into(), window.timestamp.into());
    }
    root.insert("elements".into(), serde_json::Value::Array(merged.into_iter().map(serde_json::Value::Object).collect()));
    crate::download::write_atomic(cache_path, &root)?;
    Ok(())
}
