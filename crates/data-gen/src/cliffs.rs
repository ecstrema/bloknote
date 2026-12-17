//! Cliff download and regional cliffs.json generation (cliffs.ts, issues #55, #246, #415, #416).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::geo::ReverseGeolocator;
use crate::types::{el_id, el_type, CliffPoint, Obj, OverpassData, RegionCliffs};
use crate::util::run_pool;

/// Cliffs are downloaded on the build only (issue #55): there are more than a million of them
/// worldwide, which is too much for a client query, but per region and on demand (the app
/// downloads the cliffs.json of a region at high zoom) it stays reasonable. Climbing boulders
/// would swell the download and the regional files (they were tried in #473 and dropped), so the
/// app only edits the ones drawn on the map.
pub const WORLD_CLIFFS_QUERY: &str = "\n[out:json][timeout:1800];\nnwr[\"natural\"=\"cliff\"];\nout geom;\n";

/// Predicate matching the tags selected by WORLD_CLIFFS_QUERY (issue #416).
pub fn matches_world_cliffs_query(tags: &BTreeMap<String, String>) -> bool {
    tags.get("natural").map(String::as_str) == Some("cliff")
}

#[derive(Clone, Copy)]
struct BBox {
    x0: f64,
    x1: f64,
    y0: f64,
    y1: f64,
}

/// Longest bbox dimension a single cliffs query may span (issues #416 and #440): as large as the
/// queries still fit in the overpass.ch free plan (60 s cap, issue #285) in most areas, while
/// keeping the number of zones down. Dense zones that time out fall back to the official instance.
const ZONE_MAX_DEGREES: f64 = 30.0;
/// Overlap of neighboring zone boxes: a cliff crossing a border is fetched twice and kept once
const ZONE_MARGIN: f64 = 0.25;

pub struct Zone {
    name: String,
    bbox: BBox,
}

fn bbox_of(node: &Obj) -> Option<BBox> {
    node.get("_bbox").and_then(|b| b.as_object()).map(|b| BBox {
        x0: b.get("x0").and_then(|v| v.as_f64()).unwrap_or(0.0),
        x1: b.get("x1").and_then(|v| v.as_f64()).unwrap_or(0.0),
        y0: b.get("y0").and_then(|v| v.as_f64()).unwrap_or(0.0),
        y1: b.get("y1").and_then(|v| v.as_f64()).unwrap_or(0.0),
    })
}

/// The worldwide download split into one query per zone (issue #416): the hierarchy index is
/// walked down from the continents, packing sibling regions into groups whose bounding box stays
/// within ZONE_MAX_DEGREES — small enough for the overpass.ch free plan (60 s cap, issue #285),
/// while the deduplicating merge keeps the split safe.
pub fn cliff_zones(hierarchy_index: &Path) -> Vec<Zone> {
    let Ok(bytes) = std::fs::read(hierarchy_index) else {
        // No hierarchy index (reverse-geocoding-data not built): the caller falls back to one query
        return Vec::new();
    };
    let Ok(value) = serde_json::from_slice::<Obj>(&bytes) else { return Vec::new() };
    let Some(world) = value.get("world").and_then(|w| w.as_object()).cloned() else { return Vec::new() };
    let mut zones: Vec<Zone> = Vec::new();
    for (name, node) in &world {
        if name == "_bbox" {
            continue;
        }
        if let Some(node) = node.as_object() {
            walk(&mut vec![name.clone()], node, &mut zones);
        }
    }
    zones
}

fn walk(path: &mut Vec<String>, node: &Obj, zones: &mut Vec<Zone>) {
    let Some(bbox) = bbox_of(node) else { return };
    let children: Vec<(&String, &serde_json::Value)> = node.iter().filter(|(key, _)| *key != "_bbox").collect();
    let splittable = !children.is_empty() && children.iter().all(|(_, child)| child.as_object().and_then(bbox_of).is_some());
    if !splittable || f64::max(bbox.x1 - bbox.x0, bbox.y1 - bbox.y0) <= ZONE_MAX_DEGREES {
        zones.push(Zone { name: zone_name(&path.join("-")), bbox });
        return;
    }
    let mut siblings: Vec<(String, BBox)> = children
        .iter()
        .filter_map(|(name, child)| child.as_object().and_then(bbox_of).map(|bbox| ((*name).clone(), bbox)))
        .collect();
    siblings.sort_by(|a, b| a.1.y0.total_cmp(&b.1.y0).then(a.1.x0.total_cmp(&b.1.x0)));
    for group in pack_siblings(&siblings) {
        if group.names.len() == 1 {
            path.push(group.names[0].clone());
            if let Some(child) = node.get(path.last().unwrap()).and_then(|c| c.as_object()) {
                walk(path, child, zones);
            }
            path.pop();
        } else {
            path.extend(group.names.iter().cloned());
            zones.push(Zone { name: zone_name(&path.join("-")), bbox: group.bbox });
            for _ in &group.names {
                path.pop();
            }
        }
    }
}

struct PackedGroup {
    names: Vec<String>,
    bbox: BBox,
}

/// Greedily packs sibling regions into contiguous groups whose union bbox fits ZONE_MAX_DEGREES.
fn pack_siblings(children: &[(String, BBox)]) -> Vec<PackedGroup> {
    let mut groups: Vec<PackedGroup> = Vec::new();
    for (name, bbox) in children {
        if let Some(group) = groups.last_mut() {
            let merged = BBox {
                x0: group.bbox.x0.min(bbox.x0),
                x1: group.bbox.x1.max(bbox.x1),
                y0: group.bbox.y0.min(bbox.y0),
                y1: group.bbox.y1.max(bbox.y1),
            };
            if f64::max(merged.x1 - merged.x0, merged.y1 - merged.y0) <= ZONE_MAX_DEGREES {
                group.names.push(name.clone());
                group.bbox = merged;
                continue;
            }
        }
        groups.push(PackedGroup { names: vec![name.clone()], bbox: *bbox });
    }
    groups
}

/// Zone names are cache file names: cap them, staying unique with a hash of the full path.
fn zone_name(path: &str) -> String {
    const MAX_ZONE_NAME: usize = 120;
    if path.len() <= MAX_ZONE_NAME {
        return path.to_string();
    }
    // Math.imul(h, 31) + c.charCodeAt(0) | 0, then toString(36)
    let hash = path.chars().fold(0i32, |h, c| h.wrapping_mul(31).wrapping_add(c as u32 as i32));
    let prefix: String = path.chars().take(MAX_ZONE_NAME).collect();
    format!("{prefix}-{}", crate::util::to_base36(hash as i64))
}

fn cliffs_zone_query(bbox: &BBox) -> String {
    // Overpass longitudes are [-180, 180]: hierarchy bboxes can go beyond both (dateline-crossing regions)
    let bbox = [
        f64::max(-90.0, bbox.y0 - ZONE_MARGIN),
        f64::max(-180.0, bbox.x0 - ZONE_MARGIN),
        f64::min(90.0, bbox.y1 + ZONE_MARGIN),
        f64::min(180.0, bbox.x1 + ZONE_MARGIN),
    ];
    format!("[out:json][timeout:600];\nnwr[\"natural\"=\"cliff\"]({},{},{},{});\nout geom;", bbox[0], bbox[1], bbox[2], bbox[3])
}

/// Zones are updated strictly one at a time: the overpass.ch free plan allows a single query at a
/// time, and the free instances follow the same etiquette (issue #285), so no Overpass query ever
/// runs in parallel. It also bounds the memory held by the heavy caches.
const ZONES_IN_PARALLEL: usize = 1;

/// At most this many zone bootstraps (full Overpass downloads of missing zones) per build
/// (issue #440): the build would take hours otherwise. The missing zones are fetched by the
/// following builds, so the worldwide cliffs gradually build up. Cached zones always only need
/// the cheap replication diff update, whatever the number of missing ones.
const ZONES_BOOTSTRAPPED_PER_BUILD: usize = 8;

/// Updates the raw cliff zone caches with the OSM replication diffs, bootstrapping at most 8
/// missing zones per build (issue #440). Purely downloads, no merge and no output: the caller
/// persists the caches right after this step, so a failure of any later build step (merge, scan,
/// tests, site build) never costs the expensive Overpass queries (issues #55, #527).
pub fn update_cliffs_caches(hierarchy_index: &Path, output_path: &Path, force: bool) -> Result<(), String> {
    let zones = cliff_zones(hierarchy_index);
    let directory = output_path.parent().unwrap_or(Path::new("."));

    if zones.is_empty() {
        // No hierarchy index: one worldwide query as bootstrap (measured 244 s in December 2026,
        // beyond the overpass.ch free plan), so it keeps using the official instance (issue #285).
        return update_or_bootstrap(&output_path.to_path_buf(), WORLD_CLIFFS_QUERY, force, "cliffs data", false);
    }

    // One cache per zone (issue #416), kept current with the OSM replication diffs. An explicit
    // `--redownload` fetches every zone, otherwise at most ZONES_BOOTSTRAPPED_PER_BUILD missing
    // zones are bootstrapped (issue #440) and every existing zone only gets the cheap diff update.
    let zone_paths: Vec<(String, String, PathBuf)> = zones
        .iter()
        .map(|zone| (zone.name.clone(), cliffs_zone_query(&zone.bbox), directory.join(format!("cliffs-{}.json", zone.name))))
        .collect();
    let mut selected = zone_paths;
    if !force {
        selected = select_zone_updates(selected, ZONES_BOOTSTRAPPED_PER_BUILD);
    }
    run_pool(&selected, ZONES_IN_PARALLEL, |(name, query, path)| {
        update_or_bootstrap(path, query, force, &format!("cliffs data ({name})"), true)
    })?;

    // Zone caches of a previous, different split would pollute the merge
    if let Ok(entries) = std::fs::read_dir(directory) {
        for entry in entries.flatten() {
            let file = entry.file_name().to_string_lossy().into_owned();
            if file.starts_with("cliffs-")
                && file.ends_with(".json")
                && !zones.iter().any(|zone| file == format!("cliffs-{}.json", zone.name))
            {
                println!("warning: Removing obsolete cliffs zone cache {file}");
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(())
}

/// Selects the zone caches to update: the missing zones first (at most `bootstraps` of them get a
/// full Overpass download, stalest candidates first), then every existing zone (its diff update is
/// cheap and keeps the merged cache fresh).
pub(crate) fn select_zone_updates(zone_paths: Vec<(String, String, PathBuf)>, bootstraps: usize) -> Vec<(String, String, PathBuf)> {
    // Missing zones first (their bootstrap adds the most), then the stalest caches
    let mut sorted = zone_paths;
    sorted.sort_by_key(|(_, _, path)| {
        let timestamp = peek_timestamp(path);
        (usize::from(!timestamp.is_empty()), timestamp)
    });
    let missing = sorted.iter().filter(|(_, _, path)| !path.exists()).count();
    let keep_missing = bootstraps.min(missing);
    if missing > 0 {
        println!(
            "cliffs: bootstrapping {keep_missing} of the {missing} missing zones this build, {} still pending (issue #440)",
            missing - keep_missing,
        );
    }
    // The missing zones sort first: skip the ones beyond the bootstrap cap instead of truncating
    // the head, which would download more than the cap and skip the existing zones' diff updates
    sorted.into_iter().skip(missing - keep_missing).collect()
}

/// Refreshes the merged cliffs cache from the zone caches when they advanced past it: a purely
/// local operation (no network). With `no_update` (no download phase ran), a merged cache written
/// by an older data-gen on one compact line is re-merged once, so the streaming scan can read it.
pub fn refresh_merged_cliffs_cache(hierarchy_index: &Path, output_path: &Path) -> Result<(), String> {
    let zones = cliff_zones(hierarchy_index);
    if zones.is_empty() {
        // No hierarchy index: the worldwide query of the update phase wrote the merged cache
        // directly, there is nothing to merge
        if !output_path.exists() {
            return Err(format!("no cliffs cache at {} (run without --no-update or with --redownload)", output_path.display()));
        }
        return Ok(());
    }

    // The merge is skipped when no zone cache advanced past the merged one: the daily runs only
    // apply diffs, and re-merging the ~2 GB of zone caches takes minutes for nothing. A merged
    // cache written by an older data-gen on one compact line is re-merged once: the streaming
    // scan can only read the one-element-per-line format (see write_merged_cache).
    let directory = output_path.parent().unwrap_or(Path::new("."));
    let newest_zone = zones
        .iter()
        .map(|zone| peek_timestamp(&directory.join(format!("cliffs-{}.json", zone.name))))
        .max()
        .unwrap_or_default();
    let merged_timestamp = peek_timestamp(output_path);
    if !merged_timestamp.is_empty()
        && merged_timestamp.as_str() >= newest_zone.as_str()
        && is_streamable_cache(output_path)
    {
        println!("Using cached cliffs data from {} (data of {merged_timestamp})", output_path.display());
        return Ok(());
    }

    let zone_names: Vec<String> = zones.iter().map(|zone| zone.name.clone()).collect();
    merge_zone_caches(&zone_names, directory, output_path)
}

/// Deduplicating merge of the zone caches into the single raw cache that the static API reads: a
/// cliff crossing a zone border is fetched by both neighbors and kept once (the last zone wins).
/// Zones still missing (not bootstrapped yet, issue #440) are skipped: the merged cliffs grow as
/// they come in. Elements are kept as raw JSON text, one parsed zone at a time, and written one
/// per line (see write_merged_cache): holding the parsed values of every zone at once outran the
/// CI runner's memory once all the zones had been bootstrapped.
pub(crate) fn merge_zone_caches(zone_names: &[String], directory: &Path, output_path: &Path) -> Result<(), String> {
    let mut by_id: BTreeMap<String, String> = BTreeMap::new();
    let mut timestamp = String::new();
    let mut total_elements = 0usize;
    let mut merged_zones = 0usize;
    for name in zone_names {
        let zone_file = directory.join(format!("cliffs-{name}.json"));
        let Ok(bytes) = std::fs::read(&zone_file) else {
            continue;
        };
        let zone_data = OverpassData::parse(&bytes)?;
        drop(bytes);
        merged_zones += 1;
        if let Some(zone_timestamp) = zone_data.timestamp_osm_base() {
            if zone_timestamp.as_bytes() > timestamp.as_bytes() {
                timestamp = zone_timestamp.to_string();
            }
        }
        if let Some(elements) = zone_data.root.get("elements").and_then(|elements| elements.as_array()) {
            total_elements += elements.len();
            for element in elements {
                if let Some(el) = element.as_object() {
                    match serde_json::to_string(el) {
                        Ok(text) => {
                            by_id.insert(crate::types::el_key(el), text);
                        }
                        Err(error) => return Err(error.to_string()),
                    }
                }
            }
        }
    }
    if merged_zones == 0 {
        // No zone has been bootstrapped yet (cold cache on the first builds, issue #440): write
        // an empty cliffs file so the pipeline can proceed, the next builds fill it up
        println!("warning: no cliffs zone cache exists yet, writing an empty merged cache");
    }
    let count = by_id.len();
    write_merged_cache(output_path, &timestamp, &by_id)?;
    println!(
        "cliffs: merged {count} cliffs from {merged_zones} of {} zones ({} duplicates removed in the overlapping boxes, {} zones not bootstrapped yet, data of {timestamp})",
        zone_names.len(),
        total_elements - count,
        zone_names.len() - merged_zones,
    );
    Ok(())
}

/// Writes the merged cache atomically as valid JSON with one element per line: the header line
/// ends with the opening bracket of the elements array, so `merged_elements` can stream the file
/// back without ever holding the ~1 GB document in memory, and `peek_timestamp` still finds
/// `timestamp_osm_base` in the first bytes.
fn write_merged_cache(path: &Path, timestamp: &str, by_id: &BTreeMap<String, String>) -> Result<(), String> {
    use std::io::Write;
    let temporary = path.with_extension("json.tmp");
    let mut writer =
        std::io::BufWriter::with_capacity(1 << 20, std::fs::File::create(&temporary).map_err(|e| e.to_string())?);
    let written = (|| -> std::io::Result<()> {
        write!(
            writer,
            "{{\n\"version\":0.6,\"osm3s\":{{\"timestamp_osm_base\":{}}},\"elements\":[",
            serde_json::to_string(timestamp).map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        )?;
        for (index, text) in by_id.values().enumerate() {
            write!(writer, "\n{text}")?;
            if index + 1 < by_id.len() {
                write!(writer, ",")?;
            }
        }
        write!(writer, "\n]\n}}\n")
    })();
    written.map_err(|e| e.to_string())?;
    std::fs::rename(&temporary, path).map_err(|e| e.to_string())
}

/// Whether the merged cache carries the one-element-per-line format of write_merged_cache: a
/// cache written by an older data-gen is a single compact line and must be re-merged once.
pub(crate) fn is_streamable_cache(path: &Path) -> bool {
    use std::io::Read;
    let Ok(mut handle) = std::fs::File::open(path) else { return false };
    let mut magic = [0u8; 2];
    handle.read(&mut magic).is_ok_and(|read| read == 2 && magic == *b"{\n")
}

/// Streams the elements of the merged cache, parsing one line at a time (one element per line,
/// see write_merged_cache) so the ~1 GB document never sits in memory whole. The lines that are
/// not elements (the header ending with the array's opening bracket, the closing brackets) are
/// skipped.
fn merged_elements(path: &Path) -> Box<dyn Iterator<Item = Obj>> {
    use std::io::BufRead;
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(_) => return Box::new(std::iter::empty()),
    };
    Box::new(std::io::BufReader::with_capacity(1 << 20, file).lines().filter_map(|line| {
        let line = line.ok()?;
        // The element separator comma rides at the end of the element's line
        let trimmed = line.trim_end().trim_end_matches(',');
        if trimmed.starts_with('{') && !trimmed.ends_with('[') {
            serde_json::from_str::<Obj>(trimmed).ok()
        } else {
            None
        }
    }))
}

fn update_or_bootstrap(cache_path: &PathBuf, query: &str, force: bool, subject: &str, overpass_ch: bool) -> Result<(), String> {
    if force || !cache_path.exists() {
        // Bootstrap: full Overpass download, only on demand (manual redownload or first run)
        return crate::download::download_overpass_data(query, cache_path, force, subject, overpass_ch, None);
    }
    let options = crate::replication::DiffUpdateOptions { selector: &matches_world_cliffs_query, filter_key: "cliffs", out: "geom", subject };
    crate::replication::update_cache_with_diffs(cache_path, &options).map_err(|e| e.to_string())
}

/// Reads `osm3s.timestamp_osm_base` from the start of an Overpass JSON file, without parsing it.
pub(crate) fn peek_timestamp(file: &Path) -> String {
    use std::io::Read;
    let Ok(mut handle) = std::fs::File::open(file) else { return String::new() };
    let mut buffer = [0u8; 2048];
    let read = handle.read(&mut buffer).unwrap_or(0);
    let text = String::from_utf8_lossy(&buffer[..read]);
    let Some(start) = text.find("\"timestamp_osm_base\":\"") else { return String::new() };
    let rest = &text[start + 22..];
    match rest.find('"') {
        Some(end) => rest[..end].to_string(),
        None => String::new(),
    }
}

/// Cap on the coordinates of a regional cliffs.json: cliff-dense regions (Utah has ~50k cliff
/// ways) would download tens of MB otherwise. When the region exceeds the budget, every cliff
/// line is thinned proportionally, keeping its shape and the node ids of the kept points
/// (issue #415).
const MAX_REGION_GEOMETRY_POINTS: usize = 400_000;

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
    Some(
        decimate_indices(points.len(), max_points)?
            .iter()
            .map(|&i| points[i])
            .collect(),
    )
}

/// Cap on the coordinates kept for a tree cliff way in the climbing dataset (issue #441): the
/// dataset only displays them, the cliffs.json files carry the full editable geometry.
const MAX_DATASET_GEOMETRY_POINTS: usize = 100;

/// The result of one streaming pass over the merged cache (scan_cliffs): the decimated geometry
/// of every cliff way for the dataset (issue #441) and the cliff points of every region for the
/// regional cliffs.json files.
pub struct CliffScan {
    pub timestamp: String,
    pub geometries: BTreeMap<i64, Vec<[f64; 2]>>,
    pub by_region: BTreeMap<String, Vec<CliffPoint>>,
    pub outside: usize,
}

/// Batch size of the streaming scan: enough to amortize the parallel geolocation, small enough
/// that only one batch of parsed elements is in memory at a time.
const SCAN_BATCH_ELEMENTS: usize = 8_192;

/// Reads the merged cliffs cache in one bounded-memory pass: elements are parsed one line at a
/// time and geolocated in parallel batches. It collects the same data as the whole-cache parse of
/// the previous data-gen, whose parsed values no longer fit in the CI runner's memory once every
/// zone had been bootstrapped.
pub fn scan_cliffs(path: &Path, hierarchy_index: &Path, reverse_geocoding_data_directory: &Path) -> Result<CliffScan, String> {
    if !path.exists() {
        return Err(format!("no cliffs cache at {}", path.display()));
    }
    let mut scan = CliffScan {
        timestamp: peek_timestamp(path),
        geometries: BTreeMap::new(),
        by_region: BTreeMap::new(),
        outside: 0,
    };
    let mut batch: Vec<Obj> = Vec::with_capacity(SCAN_BATCH_ELEMENTS);
    for element in merged_elements(path) {
        // Cap on the coordinates kept for a tree cliff way in the climbing dataset (issue #441):
        // the dataset only displays them, the cliffs.json files carry the full editable geometry
        if el_type(&element) == "way" {
            if let Some(geometry) = element.get("geometry").and_then(geometry_points) {
                if let Some(decimated) = decimate_geometry(&geometry, MAX_DATASET_GEOMETRY_POINTS) {
                    scan.geometries.insert(el_id(&element), decimated);
                }
            }
        }
        batch.push(element);
        if batch.len() == SCAN_BATCH_ELEMENTS {
            geolocate_batch(&batch, hierarchy_index, reverse_geocoding_data_directory, &mut scan);
            batch.clear();
        }
    }
    if !batch.is_empty() {
        geolocate_batch(&batch, hierarchy_index, reverse_geocoding_data_directory, &mut scan);
    }
    Ok(scan)
}

/// Geolocates one batch of cliff elements: each rayon worker owns a geolocator with its own
/// boundary cache, and the per-region order stays the one of the raw cache (the chunks are
/// processed in parallel, concatenated in order).
fn geolocate_batch(batch: &[Obj], hierarchy_index: &Path, data_dir: &Path, scan: &mut CliffScan) {
    let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).max(1);
    let chunk_size = batch.len().div_ceil(workers).max(1);
    let results: Vec<(Vec<(String, CliffPoint)>, usize)> = batch
        .chunks(chunk_size)
        .collect::<Vec<_>>()
        .into_par_iter()
        .map(|chunk| {
            let geolocator = ReverseGeolocator::new(hierarchy_index, data_dir, 100);
            let mut matched: Vec<(String, CliffPoint)> = Vec::new();
            let mut outside = 0usize;
            for el in chunk {
                let Some(point) = to_cliff_point(el) else { continue };
                // The center of a long cliff way can fall outside of its region on the borders:
                // acceptable, only the crags displayed next to it matter.
                match geolocator.geolocate(point.lon, point.lat) {
                    Some(location) => matched.push((location.join("/"), point)),
                    None => outside += 1,
                }
            }
            (matched, outside)
        })
        .collect();
    for (matched, outside) in results {
        scan.outside += outside;
        for (region, point) in matched {
            scan.by_region.entry(region).or_default().push(point);
        }
    }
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
/// cannot display sub-centimeter positions, and the shorter numbers shrink the biggest per-visit
/// download, the regional cliffs.json (issues #519, #521).
fn round6([lon, lat]: [f64; 2]) -> [f64; 2] {
    [(lon * 1e6).round() / 1e6, (lat * 1e6).round() / 1e6]
}

/// Converts an Overpass element to a CliffPoint (cliffs.ts toCliffPoint): the representative point
/// is the middle of the geometry, and cliff ways keep their full line geometry with the node ids
/// so the app draws and edits them from the static files alone (issues #246, #473).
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
    // Cliff ways carry their full geometry and their node ids so the map can draw and edit them
    // without downloading anything from the OSM API (issues #246, #473); relations fall back to
    // their representative point
    let mut line = None;
    let mut nodes = None;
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

/// Writes a `cliffs.json` file in each region directory that already exists (i.e. holds climbing
/// data): cliffs in regions without any crag are unreachable in the app, so they are dropped.
pub fn write_cliff_files(scan: CliffScan, out_api_directory: &Path) -> Result<(), String> {
    let regions_with_cliffs = scan.by_region.len();
    let mut written = 0usize;
    for (region, cliffs) in scan.by_region {
        let target = out_api_directory.join(&region).join("cliffs.json");
        // Only regions generated by the climbing data pipeline exist
        if target.parent().map(|p| !p.exists()).unwrap_or(true) {
            continue;
        }
        // Cliff-dense regions (Utah has ~50k cliff ways) would download tens of MB at zoom 18+:
        // when the region exceeds the coordinate budget, every cliff line is thinned
        // proportionally, keeping its shape and the node ids of the kept points (issue #415)
        let mut cliffs = cliffs;
        let total_points: usize = cliffs.iter().map(|cliff| cliff.geometry.as_ref().map(Vec::len).unwrap_or(0)).sum();
        let thinning = total_points as f64 / MAX_REGION_GEOMETRY_POINTS as f64;
        if thinning > 1.0 {
            for cliff in cliffs.iter_mut() {
                let Some(geometry) = &cliff.geometry else { continue };
                let max = ((geometry.len() as f64 / thinning).round() as usize).max(2);
                let Some(indices) = decimate_indices(geometry.len(), max) else { continue };
                cliff.geometry = Some(indices.iter().map(|&i| geometry[i]).collect());
                if let Some(nodes) = &cliff.nodes {
                    cliff.nodes = Some(indices.iter().map(|&i| nodes[i]).collect());
                }
            }
        }
        let data = RegionCliffs { timestamp: scan.timestamp.clone(), cliffs };
        if let Some(parent) = target.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let json = serde_json::to_string(&data).expect("cliffs.json serialization failed");
        let _ = std::fs::write(&target, json);
        // The tiled archive of the same data: the map fetches only the tiles of its viewport
        // through range requests instead of the whole JSON (issue #616)
        if let Err(error) = crate::vectile::write_region_archive(target.parent().unwrap(), &scan.timestamp, &data.cliffs) {
            println!("warning: could not write the cliff tiles of {region}: {error}");
        }
        written += 1;
    }
    println!("cliffs: {regions_with_cliffs} regions with cliffs, {written} files written, {} outside of every region", scan.outside);
    Ok(())
}

// rayon parallel iteration
use rayon::prelude::*;
