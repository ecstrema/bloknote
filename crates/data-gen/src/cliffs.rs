//! Worldwide cliff cache and the cliff tile archive (issues #55, #246, #416, #616).
//!
//! One raw cache, `src/cliffs.json`, holds every `natural=cliff` of the planet: it is bootstrapped
//! once by a worldwide Overpass query and then only follows the OSM replication diffs. The build
//! tiles it into a single `world/cliffs.pmtiles` archive that the map reads through range
//! requests.

use std::collections::BTreeMap;
use std::path::Path;

use crate::types::{el_id, el_type, CliffPoint, Obj};

/// Cliffs are downloaded on the build only (issue #55): there are more than a million of them
/// worldwide, which is too much for a client query. Climbing boulders would swell the download
/// and the archive (they were tried in #473 and dropped), so the app only edits the ones drawn on
/// the map. The worldwide query takes ~4 min, beyond the overpass.ch free plan (60 s cap, issue
/// #285): the bootstrap uses the official instance.
pub const WORLD_CLIFFS_QUERY: &str = "\n[out:json][timeout:1800];\nnwr[\"natural\"=\"cliff\"];\nout geom;\n";

/// Predicate matching the tags selected by WORLD_CLIFFS_QUERY (issue #416).
pub fn matches_world_cliffs_query(tags: &BTreeMap<String, String>) -> bool {
    tags.get("natural").map(String::as_str) == Some("cliff")
}

/// Keeps the cliffs cache current: a full worldwide download when it is missing (or `force`),
/// the OSM replication diffs otherwise. The per-zone caches of the previous data-gen are removed.
pub fn update_cliffs_cache(cache_path: &Path, force: bool) -> Result<(), String> {
    if let Ok(entries) = std::fs::read_dir(cache_path.parent().unwrap_or(Path::new("."))) {
        for entry in entries.flatten() {
            let file = entry.file_name().to_string_lossy().into_owned();
            if file.starts_with("cliffs-") && file.ends_with(".json") {
                println!("Removing the obsolete cliffs zone cache {file}");
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    if force || !cache_path.exists() {
        return crate::download::download_overpass_data(WORLD_CLIFFS_QUERY, cache_path, force, "cliffs data", false, None);
    }
    let options = crate::replication::DiffUpdateOptions {
        selector: &matches_world_cliffs_query,
        filter_key: "cliffs",
        out: ".all out geom meta;",
        subject: "cliffs data",
    };
    crate::replication::update_cache_with_diffs(cache_path, &options).map_err(|e| e.to_string())
}

/// Streams the elements of a raw cache written by `download::write_overpass_atomic` (one element
/// per line), so the ~250 MB document never sits in memory whole. The lines that are not elements
/// (the header ending with the array's opening bracket, the closing brackets) are skipped.
fn cached_elements(path: &Path) -> Result<impl Iterator<Item = Obj>, String> {
    use std::io::BufRead;
    let file = std::fs::File::open(path).map_err(|_| format!("no cliffs cache at {}", path.display()))?;
    Ok(std::io::BufReader::with_capacity(1 << 20, file).lines().filter_map(|line| {
        let line = line.ok()?;
        // The element separator comma rides at the end of the element's line
        let trimmed = line.trim_end().trim_end_matches(',');
        (trimmed.starts_with('{') && !trimmed.ends_with('[')).then(|| serde_json::from_str::<Obj>(trimmed).ok())?
    }))
}

/// Keeps the indices of an even spread of `max_points` items in between the first and last one.
pub fn decimate_indices(len: usize, max_points: usize) -> Option<Vec<usize>> {
    if len < 2 {
        return None;
    }
    if len <= max_points {
        return Some((0..len).collect());
    }
    let step = (len - 1) as f64 / (max_points - 1) as f64;
    Some((0..max_points).map(|i| (i as f64 * step).round() as usize).collect())
}

/// Keeps the first, last, and an even spread of `max_points` coordinates in between.
pub fn decimate_geometry(points: &[[f64; 2]], max_points: usize) -> Option<Vec<[f64; 2]>> {
    Some(decimate_indices(points.len(), max_points)?.iter().map(|&i| points[i]).collect())
}

/// Cap on the coordinates kept for a tree cliff way in the climbing dataset (issue #441): the
/// dataset only displays them, the tile archive carries the full editable geometry.
const MAX_DATASET_GEOMETRY_POINTS: usize = 100;

/// The result of one streaming pass over the cliffs cache: the decimated geometry of every cliff
/// way for the dataset (issue #441) and every cliff for the tile archive.
pub struct CliffScan {
    pub geometries: BTreeMap<i64, Vec<[f64; 2]>>,
    pub cliffs: Vec<CliffPoint>,
}

/// Reads the cliffs cache in one bounded-memory pass, one element at a time.
pub fn scan_cliffs(path: &Path) -> Result<CliffScan, String> {
    let mut scan = CliffScan { geometries: BTreeMap::new(), cliffs: Vec::new() };
    for element in cached_elements(path)? {
        let Some(cliff) = to_cliff_point(&element) else { continue };
        if let Some(decimated) = cliff.geometry.as_deref().and_then(|g| decimate_geometry(g, MAX_DATASET_GEOMETRY_POINTS)) {
            scan.geometries.insert(el_id(&element), decimated);
        }
        scan.cliffs.push(cliff);
    }
    Ok(scan)
}

/// Reads an Overpass `geometry` array (`[{"lon": …, "lat": …}, …]`) into coordinate pairs.
fn geometry_points(value: &serde_json::Value) -> Option<Vec<[f64; 2]>> {
    value
        .as_array()?
        .iter()
        .map(|point| {
            let point = point.as_object()?;
            Some([point.get("lon")?.as_f64()?, point.get("lat")?.as_f64()?])
        })
        .collect::<Option<Vec<[f64; 2]>>>()
}

/// Rounds a coordinate to 6 decimals (~1 cm): the Overpass cache carries 7 decimals while the map
/// cannot display sub-centimeter positions (issues #519, #521).
fn round6([lon, lat]: [f64; 2]) -> [f64; 2] {
    [(lon * 1e6).round() / 1e6, (lat * 1e6).round() / 1e6]
}

/// Converts an Overpass element to a CliffPoint: the representative point is the middle of the
/// geometry, and cliff ways keep their full line geometry with the node ids so the app draws and
/// edits them from the static tiles alone (issues #246, #473).
pub(crate) fn to_cliff_point(el: &Obj) -> Option<CliffPoint> {
    let geometry: Option<Vec<[f64; 2]>> = match el_type(el) {
        "way" => el.get("geometry").and_then(geometry_points),
        "relation" => el
            .get("members")
            .and_then(|m| m.as_array())
            .and_then(|members| members.iter().find_map(|member| member.get("geometry").and_then(geometry_points))),
        _ => None,
    }
    .map(|points| points.iter().map(|p| round6(*p)).collect());
    let coordinates = if el_type(el) == "node" {
        [el.get("lon")?.as_f64()?, el.get("lat")?.as_f64()?]
    } else {
        geometry.as_ref().and_then(|g| g.get(g.len() / 2)).copied()?
    };
    let [lon, lat] = round6(coordinates);
    let tags = crate::types::el_tags(el).unwrap_or_default();
    // Relations fall back to their representative point
    let (mut line, mut nodes) = (None, None);
    if el_type(el) == "way" {
        if let Some(geometry) = geometry {
            nodes = el
                .get("nodes")
                .and_then(|n| n.as_array())
                .map(|a| a.iter().filter_map(|v| v.as_i64()).collect::<Vec<i64>>())
                .filter(|ids| ids.len() == geometry.len());
            line = Some(geometry);
        }
    }
    let name = tags.get("name").or_else(|| tags.get("official_name")).cloned();
    Some(CliffPoint { id: crate::types::el_ref(el), lon, lat, name, geometry: line, nodes })
}
