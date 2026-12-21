//! Low-level Overpass access (download.ts): POSTs queries, falls back across instances, retries
//! with 60 s delays on failure. Overpass sends response headers only when the query is done, so
//! no read timeout is set.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Mutex, OnceLock};

use serde_json::Value;

use crate::types::Obj;

pub const USER_AGENT: &str = "bloknote/1.0";
const GLOBAL_RETRIES: u32 = 10;
const GLOBAL_RETRY_DELAY: std::time::Duration = std::time::Duration::from_secs(60);

pub fn client() -> &'static reqwest::blocking::Client {
    static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(None)
            .connect_timeout(std::time::Duration::from_secs(60))
            .build()
            .expect("failed to build the HTTP client")
    })
}

/// The overpass.ch API key (issue #285): `OVERPASS_CH_API_KEY` or `VITE_OVERPASS_CH_API_KEY`.
pub fn overpass_ch_api_key() -> String {
    for key in ["OVERPASS_CH_API_KEY", "VITE_OVERPASS_CH_API_KEY"] {
        if let Ok(value) = std::env::var(key) {
            if !value.is_empty() {
                return value;
            }
        }
    }
    String::new()
}

/// Overpass endpoints in priority order (packages/common/src/overpass.ts).
fn instances(overpass_ch: bool) -> Vec<(&'static str, String)> {
    let key = overpass_ch_api_key();
    let mut instances = Vec::new();
    if !key.is_empty() && overpass_ch {
        instances.push(("overpass.ch", format!("https://api.overpass.ch/v1/{key}/interpreter")));
    }
    instances.push(("overpass-api.de", "https://overpass-api.de/api/interpreter".to_string()));
    instances.push(("private.coffee", "https://overpass.private.coffee/api/interpreter".to_string()));
    instances
}

fn truncate(text: &str, max: usize) -> &str {
    let mut end = max.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// Logs an Overpass provider decision once per run: the retries and the many cliffs zone queries
/// would otherwise repeat the same line hundreds of times (issue #445).
fn log_overpass_ch_skip_once(reason: &'static str) {
    static LOGGED: Mutex<BTreeSet<&'static str>> = Mutex::new(BTreeSet::new());
    if let Ok(mut logged) = LOGGED.lock() {
        if logged.insert(reason) {
            println!("Overpass: overpass.ch is not used, {reason}");
        }
    }
}

/// POSTs the query to every instance in turn, validating the JSON response (download.ts postOverpass).
pub fn post_overpass(query: &str, overpass_ch: bool) -> Result<String, String> {
    // Make the provider choice visible in the build logs (issue #445): why overpass.ch is skipped
    if !overpass_ch {
        log_overpass_ch_skip_once("this query exceeds the overpass.ch free plan (60 s cap, issue #285)");
    } else if overpass_ch_api_key().is_empty() {
        log_overpass_ch_skip_once("no OVERPASS_CH_API_KEY is configured (issue #285)");
    }
    let mut failures: Vec<String> = Vec::new();
    for (index, (name, endpoint)) in instances(overpass_ch).into_iter().enumerate() {
        let result = (|| -> Result<String, String> {
            let response = client()
                .post(&endpoint)
                .header("Accept", "application/json")
                .header("Content-Type", "text/plain; charset=utf-8")
                .body(query.to_string())
                .send()
                .map_err(|e| e.to_string())?;
            let status = response.status();
            let body = response.bytes().map_err(|e| e.to_string())?;
            let text = String::from_utf8_lossy(&body).into_owned();
            if status.as_u16() != 200 {
                // The body of a 400 holds the Overpass parse error with the position: keep enough of
                // it to debug the query
                return Err(format!("{} {}: {}", status.as_u16(), status.canonical_reason().unwrap_or(""), truncate(&text, 2000)));
            }
            let data: Value = serde_json::from_str(&text).map_err(|e| format!("invalid JSON ({e})"))?;
            let remark = data.get("remark").and_then(|r| r.as_str()).unwrap_or("");
            let valid = data.get("elements").and_then(|e| e.as_array()).is_some() && !remark.to_lowercase().contains("error");
            if !valid {
                return Err(if remark.is_empty() { "Overpass returned an invalid response".to_string() } else { remark.to_string() });
            }
            Ok(text)
        })();
        match result {
            Ok(body) => {
                if index > 0 {
                    println!("Overpass: query succeeded via {name} after the previous instances failed");
                }
                return Ok(body);
            }
            Err(message) => {
                // Make the fallbacks visible in the build logs: a failing overpass.ch (plan limit,
                // rejected key) would otherwise silently switch to the official instance (issue #440)
                println!("warning: Overpass instance {name} failed: {}", truncate(&message, 2000));
                failures.push(format!("{name}: {message}"));
            }
        }
    }
    Err(format!("Overpass failed. {}", failures.join("; ")))
}

/// Runs one Overpass query, retrying up to 10 times with 60 s between attempts and rejecting any
/// remark (an incomplete result) (download.ts postOverpassWithRetries).
pub fn post_overpass_with_retries(subject: &str, query: &str, overpass_ch: bool) -> Result<Obj, String> {
    let mut error;
    for attempt in 0..=GLOBAL_RETRIES {
        let outcome = match post_overpass(query, overpass_ch) {
            Ok(body) => match serde_json::from_str::<Value>(&body) {
                Ok(data) => match data.get("remark").and_then(|r| r.as_str()) {
                    Some(remark) => Err(format!("Overpass returned an incomplete result: {remark}")),
                    None => Ok(data.as_object().cloned().expect("valid response")),
                },
                Err(e) => Err(format!("invalid JSON ({e})")),
            },
            Err(message) => Err(message),
        };
        match outcome {
            Ok(data) => return Ok(data),
            Err(message) => {
                error = message;
                if attempt >= GLOBAL_RETRIES {
                    return Err(format!("Failed to download {subject}: {error}"));
                }
                println!(
                    "warning: Overpass failed ({}), retrying in 60 s ({} tries left)",
                    truncate(&error, 300),
                    GLOBAL_RETRIES - attempt
                );
                std::thread::sleep(GLOBAL_RETRY_DELAY);
            }
        }
    }
    unreachable!()
}

/// Writes a raw Overpass cache atomically via a `.tmp` file, as valid JSON with one element per
/// line: the header line ends with the opening bracket of the elements array, so the cliffs scan
/// streams the file back line by line instead of parsing the whole document.
pub fn write_overpass_atomic(path: &std::path::Path, root: &Obj) -> Result<(), String> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let temporary = path.with_extension("json.tmp");
    let mut writer = std::io::BufWriter::with_capacity(1 << 20, std::fs::File::create(&temporary).map_err(|e| e.to_string())?);
    let empty = Vec::new();
    let elements = root.get("elements").and_then(Value::as_array).unwrap_or(&empty);
    let written = (|| -> Result<(), Box<dyn std::error::Error>> {
        write!(writer, "{{\n")?;
        for (key, value) in root.iter().filter(|(key, _)| *key != "elements") {
            write!(writer, "{}:{},", serde_json::to_string(key)?, serde_json::to_string(value)?)?;
        }
        write!(writer, "\"elements\":[")?;
        for (index, element) in elements.iter().enumerate() {
            write!(writer, "\n{}{}", serde_json::to_string(element)?, if index + 1 < elements.len() { "," } else { "" })?;
        }
        write!(writer, "\n]\n}}\n")?;
        writer.flush()?;
        Ok(())
    })();
    written.map_err(|e| e.to_string())?;
    std::fs::rename(&temporary, path).map_err(|e| e.to_string())
}

/// Downloads and caches one Overpass result, keeping any existing cache unless `force` is set.
/// `filter` drops the downloaded elements whose tags it rejects before the cache is written
/// (issue #421): the queries stay regex-free and the filtering happens locally instead.
pub fn download_overpass_data(
    query: &str,
    output_path: &std::path::Path,
    force: bool,
    subject: &str,
    overpass_ch: bool,
    filter: Option<&dyn Fn(&BTreeMap<String, String>) -> bool>,
) -> Result<(), String> {
    if !force && output_path.exists() {
        let cached_ok = std::fs::read(output_path)
            .map(|bytes| {
                serde_json::from_slice::<Value>(&bytes)
                    .map(|v| v.get("elements").and_then(|e| e.as_array()).is_some())
                    .unwrap_or(false)
            })
            .unwrap_or(false);
        if cached_ok {
            println!("Using cached {subject} from {}", output_path.display());
            return Ok(());
        }
        println!("warning: Invalid {subject} cache at {}: downloading a fresh copy", output_path.display());
    }
    let mut data = post_overpass_with_retries(subject, query, overpass_ch)?;
    if let Some(filter) = filter {
        if let Some(elements) = data.get_mut("elements").and_then(|e| e.as_array_mut()) {
            let before = elements.len();
            elements.retain(|el| el.as_object().is_some_and(|el| filter(&crate::types::el_tags(el).unwrap_or_default())));
            println!("Filtered {subject}: keeping {} of {before} elements", elements.len());
        }
    }
    write_overpass_atomic(output_path, &data)?;
    let count = data.get("elements").and_then(|e| e.as_array()).map(Vec::len).unwrap_or(0);
    println!("Saved {count} elements to {}", output_path.display());
    Ok(())
}
