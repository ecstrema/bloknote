//! Small utilities shared by the pipeline: JS-compatible slugify, XML escaping, time formatting.

use std::time::{SystemTime, UNIX_EPOCH};

use unicode_normalization::UnicodeNormalization;

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64
}

/** JS `Date.parse` for the ISO timestamps OSM and Overpass produce. */
pub fn parse_iso_ms(s: &str) -> Option<i64> {
    let trimmed = s.trim();
    chrono::DateTime::parse_from_rfc3339(trimmed)
        .ok()
        .map(|d| d.timestamp_millis())
        .or_else(|| {
            chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S%.f")
                .ok()
                .map(|d| d.and_utc().timestamp_millis())
        })
}

/** JS `new Date(ms).toUTCString()`, e.g. `Sun, 07 Dec 2026 09:21:02 GMT`. */
pub fn to_utc_string(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap()
        .format("%a, %d %b %Y %H:%M:%S GMT")
        .to_string()
}

/// `slugify` from @bloknote/reverse-geocoding-data, ported exactly (used for API path segments).
pub fn slugify(text: &str) -> String {
    let lower = text.to_lowercase();
    let mapped: String = lower
        .chars()
        .map(|c| match c {
            'ß' => "ss".to_string(),
            'æ' => "ae".to_string(),
            'œ' => "oe".to_string(),
            'ø' => "o".to_string(),
            'ł' => "l".to_string(),
            'đ' => "d".to_string(),
            c => c.to_string(),
        })
        .collect();
    // NFD, then strip the combining marks the TS regex `[̀-ͯ]` (U+0300-U+036F) removes
    let decomposed: String = mapped
        .nfd()
        .filter(|c| !('\u{0300}'..='\u{036f}').contains(c))
        .collect();
    let mut out = String::with_capacity(decomposed.len());
    let mut in_run = false;
    for c in decomposed.chars() {
        if c == '\u{2013}' || c == '\u{2014}' || c.is_whitespace() {
            if !in_run {
                out.push('-');
                in_run = true;
            }
        } else {
            in_run = false;
            if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' {
                out.push(c);
            }
        }
    }
    out
}

/** Escapes text for inclusion in an XML document (rss.ts escapeXml). */
pub fn escape_xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/** JS `encodeURIComponent`. */
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Runs `f` over `items` with at most `limit` concurrent invocations, collecting the first error.
pub fn run_pool<T: Sync>(items: &[T], limit: usize, f: impl Fn(&T) -> Result<(), String> + Sync) -> Result<(), String> {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let errors: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
    std::thread::scope(|scope| {
        for _ in 0..limit.min(items.len()) {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                if i >= items.len() {
                    break;
                }
                if let Err(e) = f(&items[i]) {
                    errors.lock().unwrap().push(e);
                }
            });
        }
    });
    errors.into_inner().unwrap().into_iter().next().map(Err).unwrap_or(Ok(()))
}
