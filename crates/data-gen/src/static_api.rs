//! Static API generation (static-api-generator.ts): partitions the climbing places into regional
//! directory buckets and writes data.json, children.json, feed.xml, download.json, data-version.json
//! and the sharded osm-index.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::geo::ReverseGeolocator;
use crate::rss;
use crate::types::{el_id, el_tag, el_type, el_version, GeographicFolderElement, Obj};
use crate::util::{now_ms, slugify};

pub struct StaticApiOptions<'a> {
    pub out_api_directory: &'a Path,
    /// Hierarchy index of @bloknote/reverse-geocoding-data.
    pub geo_index_file: &'a Path,
    /// data/ directory of @bloknote/reverse-geocoding-data.
    pub reverse_geocoding_data_directory: &'a Path,
    /// Path of the rss-previous-versions.json cache.
    pub rss_previous_versions_cache: &'a Path,
}

/// All elements indexed by `type:id`, keeping the first-insertion order like the TS `Map`.
pub struct Elements {
    pub order: Vec<String>,
    pub map: HashMap<String, Obj>,
}

impl Elements {
    pub fn get(&self, key: &str) -> Option<&Obj> {
        self.map.get(key)
    }

    pub fn iter(&self) -> impl Iterator<Item = &Obj> {
        self.order.iter().filter_map(|key| self.map.get(key))
    }
}

/// Reads the raw Overpass caches, keeping the latest version of every element (readOsmData).
pub fn read_osm_data(files: &[PathBuf]) -> Elements {
    let mut order: Vec<String> = Vec::new();
    let mut map: HashMap<String, Obj> = HashMap::new();
    for file in files {
        let bytes =
            std::fs::read(file).unwrap_or_else(|e| panic!("Missing OSM Data: Please ensure {} exists. ({e})", file.display()));
        let data = crate::types::OverpassData::parse(&bytes).unwrap_or_else(|e| panic!("invalid OSM data file {}: {e}", file.display()));
        for el in data.elements() {
            // Playground climbing walls are equipment, not climbing destinations (issue #262)
            let tags = crate::types::el_tags(&el).unwrap_or_default();
            if crate::world_points::is_playground_climbing(&tags) {
                continue;
            }
            let key = crate::types::el_key(&el);
            // The files may have been downloaded at different times: keep the latest version
            match map.get(&key) {
                Some(existing) if el_version(existing) >= el_version(&el) => continue,
                _ => {
                    if !map.contains_key(&key) {
                        order.push(key.clone());
                    }
                    map.insert(key, el);
                }
            }
        }
    }
    println!("{} elements in {} files", order.len(), files.len());
    Elements { order, map }
}

/// Identifies dependent children (so we don't geolocate a route that belongs to a crag) and
/// returns the root elements: areas/crags that are not inside another way or relation.
pub fn get_root_osm_data_nodes(elements: &Elements) -> Vec<Obj> {
    let mut parents: BTreeSet<String> = BTreeSet::new();
    for el in elements.iter() {
        if el_type(el) == "way" {
            if let Some(nodes) = el.get("nodes").and_then(|n| n.as_array()) {
                for node in nodes {
                    if let Some(id) = node.as_i64() {
                        parents.insert(crate::types::key_of("node", id));
                    }
                }
            }
        }
        if el_type(el) == "relation" {
            if let Some(members) = el.get("members").and_then(|m| m.as_array()) {
                for member in members {
                    let kind = member.get("type").and_then(|t| t.as_str()).unwrap_or("");
                    if let Some(id) = member.get("ref").and_then(|r| r.as_i64()) {
                        parents.insert(crate::types::key_of(kind, id));
                    }
                }
            }
        }
    }
    elements.iter().filter(|el| !parents.contains(&crate::types::el_key(el))).cloned().collect()
}

/// Direct tagged children of a way (only tagged geometry nodes belong in the tree, issue #280),
/// or every member of a relation.
pub(crate) fn children_of(el: &Obj, elements: &Elements) -> Vec<Obj> {
    let mut children = Vec::new();
    if el_type(el) == "way" {
        if let Some(nodes) = el.get("nodes").and_then(|n| n.as_array()) {
            // Closed ways repeat their first node: visiting it twice would emit it twice with
            // the same path (false duplicate path diagnostics)
            let mut seen: BTreeSet<i64> = BTreeSet::new();
            for node in nodes {
                let Some(id) = node.as_i64() else { continue };
                if !seen.insert(id) {
                    continue;
                }
                let Some(child) = elements.get(&crate::types::key_of("node", id)) else { continue };
                // A way mapped as a route or cliff line carries untagged geometry nodes
                if child.get("tags").and_then(|t| t.as_object()).map(|t| !t.is_empty()).unwrap_or(false) {
                    children.push(child.clone());
                }
            }
        }
    } else if el_type(el) == "relation" {
        if let Some(members) = el.get("members").and_then(|m| m.as_array()) {
            for member in members {
                let kind = member.get("type").and_then(|t| t.as_str()).unwrap_or("");
                let Some(id) = member.get("ref").and_then(|r| r.as_i64()) else { continue };
                if let Some(child) = elements.get(&crate::types::key_of(kind, id)) {
                    children.push(child.clone());
                }
            }
        }
    }
    children
}

/// One element of the subtree walk, with its slug segment and page status.
#[derive(Clone)]
pub(crate) struct WalkEntry {
    pub el: Obj,
    /// Slug segment: the element name for pages, a positional index (`0`, `1`, ...) for route parts
    pub slug: String,
    /// True when the element is a part of a parent route: it carries no page of its own, and the
    /// parent route's OSM data shows it (bottom/top points, split via ferrata segments, ...)
    pub part: bool,
}

/// True when the element is a climbing route whose children are parts of the route itself rather
/// than pages: a route way (its tagged nodes are the bottom/top points, bolts, ...), or a route
/// grouping relation (its members are the split segments of a via ferrata or multipitch).
pub(crate) fn is_route_element(el: &Obj) -> bool {
    let climbing_is_route = |value: Option<&str>| {
        value.map(|c| c.split(';').any(|v| v.trim() == "route")).unwrap_or(false)
    };
    match el_type(el) {
        "way" => {
            el_tag(el, "highway") == Some("via_ferrata") || climbing_is_route(el_tag(el, "climbing"))
        }
        "relation" => {
            el_tag(el, "type") == Some("route")
                && (climbing_is_route(el_tag(el, "climbing"))
                    || el_tag(el, "route") == Some("via_ferrata")
                    || el_tag(el, "highway") == Some("via_ferrata"))
        }
        _ => false,
    }
}

/// Depth-first iteration over the element subtree, with the slug path from the root element.
/// Children of a route element are parts: their slug is a positional index (`0`, `1`, ...) so
/// siblings sharing the route's name cannot collide, nesting into `ferrata/0/0`, `ferrata/1/0`, ...
pub(crate) fn recursive_iterate(
    el: &Obj,
    elements: &Elements,
    path: &mut Vec<WalkEntry>,
    counters: &mut HashMap<String, usize>,
    out: &mut Vec<Vec<WalkEntry>>,
) {
    out.push(path.clone());
    let route = is_route_element(el);
    let parent_path = path.iter().map(|entry| entry.slug.as_str()).collect::<Vec<_>>().join("/");
    let parent_is_part = path.last().map(|entry| entry.part).unwrap_or(false);
    for child in children_of(el, elements) {
        let part = route || parent_is_part;
        let slug = if part {
            let index = {
                let counter = counters.entry(parent_path.clone()).or_insert(0);
                let index = *counter;
                *counter += 1;
                index
            };
            index.to_string()
        } else {
            get_path_name(&child)
        };
        path.push(WalkEntry { el: child.clone(), slug, part });
        recursive_iterate(&child, elements, path, counters, out);
        path.pop();
    }
}

/// Finds a lat/lon to use for reverse geocoding (getRepresentativeCoordinates).
pub fn get_representative_coordinates(el: &Obj, elements: &Elements) -> Option<(f64, f64)> {
    get_coordinates_rec(el, elements, &mut BTreeSet::new())
}

fn get_coordinates_rec(el: &Obj, elements: &Elements, visited: &mut BTreeSet<String>) -> Option<(f64, f64)> {
    if el_type(el) == "node" {
        return Some((el.get("lon")?.as_f64()?, el.get("lat")?.as_f64()?));
    }
    if let Some(center) = el.get("center").and_then(|c| c.as_object()) {
        return Some((center.get("lon")?.as_f64()?, center.get("lat")?.as_f64()?));
    }
    if let Some(geometry) = el.get("geometry").and_then(|g| g.as_array()) {
        if let Some(first) = geometry.first().and_then(|p| p.as_object()) {
            return Some((first.get("lon")?.as_f64()?, first.get("lat")?.as_f64()?));
        }
    }
    let key = crate::types::el_key(el);
    if !visited.insert(key) {
        return None;
    }
    if el_type(el) == "way" {
        let nodes = el.get("nodes").and_then(|n| n.as_array())?;
        for id in nodes.iter().filter_map(|n| n.as_i64()) {
            if let Some(child) = elements.get(&crate::types::key_of("node", id)) {
                if let Some(coordinates) = get_coordinates_rec(child, elements, visited) {
                    return Some(coordinates);
                }
            }
        }
        return None;
    }
    if el_type(el) == "relation" {
        let members = el.get("members").and_then(|m| m.as_array())?;
        // The first member may hold no position (an empty relation, issue #561): try every member
        // in order, so a root is not lost because a memberless relation comes first
        for member in members {
            let kind = member.get("type").and_then(|t| t.as_str()).unwrap_or("");
            let Some(id) = member.get("ref").and_then(|r| r.as_i64()) else { continue };
            if let Some(child) = elements.get(&crate::types::key_of(kind, id)) {
                if let Some(coordinates) = get_coordinates_rec(child, elements, visited) {
                    return Some(coordinates);
                }
            }
        }
    }
    None
}

fn get_name(el: &Obj) -> Option<String> {
    let tags = el.get("tags")?.as_object()?;
    ["official_name", "name", "name:en", "name:fr"]
        .iter()
        .find_map(|key| tags.get(*key).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from))
}

fn get_path_name(el: &Obj) -> String {
    let fallback = format!("{}:{}", el_type(el), el_id(el));
    slugify(get_name(el).unwrap_or(fallback).as_str())
}

/// One entry of world/diagnostics.json (issue #420): the minimal description of an impacted place,
/// enough for the app to re-query it from OSM and link to it.
fn diagnostic_entry(el: &Obj, coordinates: Option<(f64, f64)>) -> Value {
    let mut entry = serde_json::json!({
        "type": el_type(el),
        "id": el_id(el),
        "name": get_name(el),
    });
    if let Some((lon, lat)) = coordinates {
        entry["lon"] = serde_json::json!(lon);
        entry["lat"] = serde_json::json!(lat);
    }
    entry
}

fn write_json(path: &Path, value: &impl serde::Serialize) {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).expect("failed to create output directory");
    }
    let json = serde_json::to_string(value).expect("serialization failed");
    std::fs::write(path, json).expect("failed to write output file");
}

/// One node of the geographic tree (MapTree in static-api-generator.ts).
#[derive(Default)]
struct TreeNode {
    children: Vec<(String, TreeNode)>,
}

impl TreeNode {
    fn add_path(&mut self, path: &[String]) {
        let mut node = self;
        for segment in path {
            let position = match node.children.iter().position(|(key, _)| key == segment) {
                Some(position) => position,
                None => {
                    node.children.push((segment.clone(), TreeNode::default()));
                    node.children.len() - 1
                }
            };
            node = &mut node.children[position].1;
        }
    }
}

/// Writes the static API (writeStaticApi).
///
/// `cliff_geometries` carries the decimated path of every cached cliff way (issue #441): the
/// climbing cache is downloaded with `out center` and lacks the way geometry, so the tree cliff
/// ways get their real path injected from the cliffs cache, and the app draws them as lines at
/// every zoom instead of a placeholder segment.
pub fn write_static_api(options: &StaticApiOptions, elements: &Elements, cliff_geometries: &BTreeMap<i64, Vec<[f64; 2]>>) {
    let geolocator = ReverseGeolocator::new(options.geo_index_file, options.reverse_geocoding_data_directory, 100);
    let root_nodes = get_root_osm_data_nodes(elements);

    // Create the geographic hierarchy
    let mut geographic_tree = TreeNode::default();
    // Current slug of every OSM feature, by index file
    let mut osm_index: HashMap<String, BTreeMap<i64, String>> = HashMap::new();
    let mut no_tags = 0usize;
    let mut empty_tags = 0usize;
    let mut cliffs = 0usize;
    // Generation diagnostics (issue #420): written to world/diagnostics.json for the app page
    let mut outside_regions: Vec<Value> = Vec::new();
    let mut duplicate_paths: Vec<Value> = Vec::new();
    let mut no_coordinates: Vec<Value> = Vec::new();

    for root_node in &root_nodes {
        let Some((lon, lat)) = get_representative_coordinates(root_node, elements) else {
            eprintln!("Failed to get representative coordinates for node {}/{}", el_type(root_node), el_id(root_node));
            no_coordinates.push(diagnostic_entry(root_node, None));
            continue;
        };
        let Some(location) = geolocator.geolocate(lon, lat) else {
            // Outside of every region of @bloknote/reverse-geocoding-data: not in the API until a
            // region is added there
            outside_regions.push(diagnostic_entry(root_node, Some((lon, lat))));
            continue;
        };

        geographic_tree.add_path(&location);
        std::fs::create_dir_all(options.out_api_directory.join(location.join("/"))).expect("failed to create region directory");

        let mut visited: BTreeSet<String> = BTreeSet::new();
        let mut counters: HashMap<String, usize> = HashMap::new();
        let mut subtree: Vec<Vec<WalkEntry>> = Vec::new();
        // The path starts with the root element itself, like the TS recursiveIterateOsmFeatureChildren
        recursive_iterate(
            root_node,
            elements,
            &mut vec![WalkEntry { el: root_node.clone(), slug: get_path_name(root_node), part: false }],
            &mut counters,
            &mut subtree,
        );

        for entries in &subtree {
            let walk = entries.last().expect("non-empty walk entry");
            let el = &walk.el;
            let Some(tags) = el.get("tags").and_then(|t| t.as_object()) else {
                no_tags += 1;
                continue;
            };
            if tags.is_empty() {
                empty_tags += 1;
                continue;
            }

            let osm_path: Vec<String> = entries.iter().map(|entry| entry.slug.clone()).collect();
            let complete_path: Vec<String> = location.iter().chain(osm_path.iter()).cloned().collect();
            let path_string = complete_path.join("/");

            // Route parts (bottom/top points, split via ferrata segments, ...) carry no page of
            // their own: the parent route is the single sidebar entry, and its OSM data shows the
            // parts. They still get a data.json at their positional slug so the app can download
            // their data, but no osm-index entry: an OSM id never resolves to a part.
            if walk.part {
                write_json(&options.out_api_directory.join(&path_string).join("data.json"), &Value::Object(el.clone()));
                continue;
            }

            // Sectors sometimes include the contour of their cliffs
            if el_type(el) == "way" && el_tag(el, "natural") == Some("cliff") {
                cliffs += 1;
                let has_children_with_tags = children_of(el, elements).iter().any(|child| child.get("tags").is_some());
                if !has_children_with_tags {
                    continue;
                }
            }

            if visited.contains(&path_string) {
                println!(
                    "warning: Duplicate path: {path_string} For routes or projects, disambiguate the name (e.g. 'Project 1'. If this shows up for a route with the same name as its sector, don't forget to set the sector as a relation and add this route to the relation."
                );
                duplicate_paths.push(Value::Object(
                    diagnostic_entry(el, None)
                        .as_object()
                        .map(|object| {
                            let mut object = object.clone();
                            object.insert("path".into(), Value::String(path_string.clone()));
                            object
                        })
                        .unwrap_or_default(),
                ));
            }
            visited.insert(path_string.clone());

            // Cliff ways carry their whole path so the map draws them as lines at every zoom
            // (issue #441): the climbing cache is downloaded with `out center` and has no way
            // geometry, so it is injected from the cliffs cache when available.
            let mut el = el.clone();
            if el_type(&el) == "way" && el_tag(&el, "natural") == Some("cliff") {
                if let Some(geometry) = cliff_geometries.get(&el_id(&el)) {
                    let geometry = Value::Array(
                        geometry
                            .iter()
                            .map(|p| serde_json::json!({"lon": p[0], "lat": p[1]}))
                            .collect(),
                    );
                    el.insert("geometry".to_string(), geometry);
                    // The node id list duplicates the injected path (issue #518): the app draws
                    // cliff ways from `geometry`, so `nodes` is dropped from the static output
                    el.remove("nodes");
                }
            } else if let Some(geometry) = el.get_mut("geometry").and_then(|g| g.as_array_mut()) {
                // Via ferrata ways come with their geometry instead of a center: the app places
                // them at their first point, the start (issue #712). Only that point is kept, the
                // whole path would swell the dataset every client downloads
                geometry.truncate(1);
            }

            write_json(&options.out_api_directory.join(&path_string).join("data.json"), &Value::Object(el.clone()));
            let index_file = crate::types::osm_index_file(el_type(&el), el_id(&el));
            osm_index.entry(index_file).or_default().insert(el_id(&el), path_string["world/".len()..].to_string());
        }
    }
    println!("no tags: {no_tags}");
    println!("empty tags: {empty_tags}");
    println!("cliffs: {cliffs}");
    if !outside_regions.is_empty() {
        println!(
            "warning: {} root elements are outside of every region, and skipped (see world/diagnostics.json)",
            outside_regions.len(),
        );
    }
    if !duplicate_paths.is_empty() {
        println!(
            "warning: {} duplicate paths (see world/diagnostics.json)",
            duplicate_paths.len(),
        );
    }
    if !no_coordinates.is_empty() {
        println!(
            "warning: {} root elements without representative coordinates (see world/diagnostics.json)",
            no_coordinates.len(),
        );
    }

    // The diagnostics of this generation (issue #420), read by the /diagnostics page of the app:
    // every impacted place is re-queried from OSM there, so only the minimal description is kept.
    write_json(
        &options.out_api_directory.join("world").join("diagnostics.json"),
        &serde_json::json!({
            "generatedAt": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            "outsideRegions": outside_regions,
            "duplicatePaths": duplicate_paths,
            "noCoordinates": no_coordinates,
        }),
    );

    for (file, bucket) in &osm_index {
        write_json(
            &options.out_api_directory.join(file),
            &Value::Object(bucket.iter().map(|(id, path)| (id.to_string(), Value::String(path.clone()))).collect()),
        );
    }

    // Add info to the geographicTree api endpoints by iterating through it.
    for (name, child_tree) in &geographic_tree.children {
        write_children_data_to_geo_tree(&options.out_api_directory.join(name), child_tree, &geolocator);
    }

    println!("Writing static child and download endpoints");
    write_static_api_metadata(&options.out_api_directory.join("world"), options.rss_previous_versions_cache);
}

/// Writes the data.json of a geographic folder, then recurses into its children.
fn write_children_data_to_geo_tree(directory: &Path, tree: &TreeNode, geolocator: &ReverseGeolocator) {
    // The region path is the directory path starting at the "world" segment, matching the
    // geolocator paths and the TS `geolocator.getName(newPath.slice(1))`
    let mut region_path: Vec<String> = directory.iter().map(|s| s.to_string_lossy().into_owned()).collect();
    let world_position = region_path.iter().position(|s| s == "world").unwrap_or(0);
    region_path.drain(..world_position);
    let (id, name) = geolocator.get_name(&region_path);
    let data = GeographicFolderElement {
        kind: "geographic",
        name: name.to_string(),
        name_id: id.unwrap_or(0),
        bbox: geolocator.get_bbox(&region_path).and_then(|v| serde_json::from_value(v.clone()).ok()),
    };
    write_json(&directory.join("data.json"), &data);
    for (child_name, child_tree) in &tree.children {
        write_children_data_to_geo_tree(&directory.join(child_name), child_tree, geolocator);
    }
}

/// A recent OSM feature with the slug and display path of the subtree holding it (issue #281).
struct RecentFeature {
    feature: Obj,
    slug: String,
    /// Display names of every named level from the world root down to the element (issue #286)
    path: Vec<String>,
}

/// Gathers every recent OSM feature of the built tree with its full display path
/// (collectRecentFeatures). Directories are walked in sorted order.
fn collect_recent_features(directory: &Path, slug: &str, path: &mut Vec<String>, entries: &mut Vec<RecentFeature>) {
    let mut child_dirs: Vec<String> = Vec::new();
    let data_path = directory.join("data.json");
    let data = std::fs::read(&data_path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    if let Some(data) = &data {
        let is_geographic = data.get("type").and_then(|t| t.as_str()) == Some("geographic");
        let name = if is_geographic {
            data.get("name").and_then(|n| n.as_str()).map(String::from)
        } else {
            data.get("tags").and_then(|t| t.get("name")).and_then(|n| n.as_str()).map(String::from)
        };
        if let Some(name) = &name {
            path.push(name.clone());
        }
        if !is_geographic {
            if let Ok(feature) = serde_json::from_slice::<Obj>(&std::fs::read(&data_path).unwrap()) {
                if rss::is_recent_item(&feature, now_ms()) {
                    entries.push(RecentFeature { feature, slug: slug.to_string(), path: path.clone() });
                }
            }
        }
        if let Ok(readable) = std::fs::read_dir(directory) {
            for entry in readable.flatten() {
                if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                    child_dirs.push(entry.file_name().to_string_lossy().into_owned());
                }
            }
        }
        if name.is_some() {
            path.pop();
        }
    } else if let Ok(readable) = std::fs::read_dir(directory) {
        for entry in readable.flatten() {
            if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                child_dirs.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
    }
    child_dirs.sort();
    for child in child_dirs {
        let child_slug = if slug.is_empty() { child.clone() } else { format!("{slug}/{child}") };
        collect_recent_features(&directory.join(&child), &child_slug, path, entries);
    }
}

/// One entry of the rss-previous-versions.json cache (issue #228).
#[derive(Clone)]
struct PreviousVersionsCacheEntry {
    version: i64,
    feature: Value,
    previous: Option<Value>,
}

type PreviousVersionsCache = HashMap<String, PreviousVersionsCacheEntry>;

fn load_previous_versions_cache(cache_file: &Path) -> PreviousVersionsCache {
    std::fs::read(cache_file)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|value| {
            value.as_object().map(|object| {
                object
                    .iter()
                    .filter_map(|(key, entry)| {
                        Some((
                            key.clone(),
                            PreviousVersionsCacheEntry {
                                version: entry.get("version")?.as_i64()?,
                                feature: entry.get("feature")?.clone(),
                                previous: entry.get("previous").cloned(),
                            },
                        ))
                    })
                    .collect()
            })
        })
        .unwrap_or_default()
}

fn save_previous_versions_cache(cache_file: &Path, cache: &PreviousVersionsCache, keep_keys: &BTreeSet<String>) {
    let pruned: serde_json::Map<String, Value> = cache
        .iter()
        .filter(|(key, _)| keep_keys.contains(*key))
        .map(|(key, entry)| {
            let mut object = serde_json::Map::new();
            object.insert("version".into(), entry.version.into());
            object.insert("feature".into(), entry.feature.clone());
            if let Some(previous) = &entry.previous {
                object.insert("previous".into(), previous.clone());
            }
            (key.clone(), Value::Object(object))
        })
        .collect();
    if let Ok(json) = serde_json::to_string(&Value::Object(pruned)) {
        if std::fs::write(cache_file, json).is_err() {
            println!("Could not persist the RSS previous-versions cache");
        }
    }
}

/// Fetches the previous version of the most recent edited elements (issue #222): the change
/// summaries are built by diffing the two versions, instead of querying changesets. Failures are
/// skipped: items simply get no "Changes" paragraph. The fetched versions are persisted between
/// builds (issue #228): only edits newer than the last build require a request.
fn fetch_previous_versions(features: Vec<&Obj>, cache: &mut PreviousVersionsCache) -> HashMap<String, Value> {
    let mut previous: HashMap<String, Value> = HashMap::new();
    for feature in features.into_iter().take(rss::RSS_CHANGES_FETCH_LIMIT) {
        let version = el_version(feature).max(1);
        if version <= 1 {
            continue;
        }
        let key = crate::types::el_key(feature);
        let entry = cache.get(&key).cloned();
        // Cache hit: the entry matches the current version (reused across builds), or is exactly
        // one version behind (its feature is the previous version we need)
        if let Some(entry) = &entry {
            if entry.previous.is_some() && entry.version == version {
                previous.insert(key, entry.previous.clone().unwrap());
                continue;
            }
            if entry.version == version - 1 {
                cache.insert(
                    key.clone(),
                    PreviousVersionsCacheEntry { version, feature: Value::Object(feature.clone()), previous: Some(entry.feature.clone()) },
                );
                previous.insert(key, entry.feature.clone());
                continue;
            }
        }
        let url = format!("{}/api/0.6/{key}/{}.json", rss::OSM_BASE_URL, version - 1);
        let element: Option<Value> = (|| {
            let response = crate::download::client().get(&url).send().and_then(|r| r.error_for_status()).ok()?;
            let text = response.text().ok()?;
            let data: Value = serde_json::from_str(&text).ok()?;
            data.get("elements")?
                .as_array()?
                .iter()
                .find(|e| e.get("type").and_then(|t| t.as_str()) == Some(el_type(feature)) && e.get("id").and_then(|i| i.as_i64()) == Some(el_id(feature)))
                .cloned()
        })();
        match element {
            Some(element) => {
                cache.insert(key.clone(), PreviousVersionsCacheEntry { version, feature: Value::Object(feature.clone()), previous: Some(element.clone()) });
                previous.insert(key, element);
            }
            None => println!("Skipping change summary for {key}: request failed"),
        }
        std::thread::sleep(std::time::Duration::from_millis(rss::RSS_CHANGES_FETCH_DELAY_MS));
    }
    previous
}

/// Writes children.json, feed.xml, download.json and data-version.json (writeStaticApiMetadata).
fn write_static_api_metadata(world_directory: &Path, cache_file: &Path) {
    let mut entries: Vec<RecentFeature> = Vec::new();
    collect_recent_features(world_directory, "", &mut Vec::new(), &mut entries);
    entries.sort_by(|a, b| {
        let timestamp = |feature: &Obj| feature.get("timestamp").and_then(|t| t.as_str()).and_then(crate::util::parse_iso_ms).unwrap_or(0);
        timestamp(&b.feature).cmp(&timestamp(&a.feature))
    });

    let mut cache = load_previous_versions_cache(cache_file);
    let features: Vec<&Obj> = entries.iter().map(|entry| &entry.feature).collect();
    let previous_versions = fetch_previous_versions(features, &mut cache);
    let keep_keys: BTreeSet<String> = entries.iter().map(|entry| crate::types::el_key(&entry.feature)).collect();
    save_previous_versions_cache(cache_file, &cache, &keep_keys);

    // One RSS post per OpenStreetMap changeset (issue #281) instead of one per element: the recent
    // elements are grouped by their changeset id, keeping the 100 most recent changesets. Posts
    // are rendered per feed (issue #286): each feed shows the tree relative to its own region.
    let mut changeset_groups: Vec<(String, Vec<rss::ChangesetEntry>)> = Vec::new(); // key: "c:<id>" or "e:<element>"
    for entry in &entries {
        let key = match entry.feature.get("changeset").and_then(|c| c.as_i64()) {
            Some(changeset) => format!("c:{changeset}"),
            None => format!("e:{}", crate::types::el_key(&entry.feature)),
        };
        let changes = previous_versions
            .get(&crate::types::el_key(&entry.feature))
            .and_then(|previous| previous.as_object())
            .and_then(|previous| rss::describe_changes(previous, &entry.feature));
        let changeset_entry = rss::ChangesetEntry { feature: entry.feature.clone(), slug: entry.slug.clone(), path: entry.path.clone(), changes };
        match changeset_groups.iter_mut().find(|(group_key, _)| *group_key == key) {
            Some((_, group)) => group.push(changeset_entry),
            None => changeset_groups.push((key, vec![changeset_entry])),
        }
    }
    let max_timestamp = |entries: &[rss::ChangesetEntry]| -> i64 {
        entries
            .iter()
            .filter_map(|entry| entry.feature.get("timestamp").and_then(|t| t.as_str()).and_then(crate::util::parse_iso_ms))
            .max()
            .unwrap_or(0)
    };
    changeset_groups.sort_by(|a, b| max_timestamp(&b.1).cmp(&max_timestamp(&a.1)));
    let groups: Vec<(String, Vec<rss::ChangesetEntry>)> = changeset_groups.into_iter().take(rss::RSS_MAX_ITEMS).collect();

    // Every node of the world, written once at the root for the app to download
    let mut download: serde_json::Map<String, Value> = serde_json::Map::new();
    visit(world_directory, "", &groups, &mut download);
    let download_json = serde_json::to_string(&download).expect("download.json serialization failed");
    let _ = std::fs::write(world_directory.join("download.json"), &download_json);
    // NDJSON companion (issue #518): one `slug\tfeature` line per element, so clients can parse
    // and insert records as the stream arrives instead of materializing the whole ~44 MB JSON
    // document in memory (the tab separator cannot occur inside a JSON string, it is escaped).
    let mut ndjson = String::with_capacity(download_json.len());
    for (slug, feature) in download.iter() {
        ndjson.push_str(slug);
        ndjson.push('\t');
        ndjson.push_str(&serde_json::to_string(feature).expect("download.ndjson serialization failed"));
        ndjson.push('\n');
    }
    let _ = std::fs::write(world_directory.join("download.ndjson"), &ndjson);
    fold_subtrees(world_directory, &download);
    // The version is the generation date, so clients can show how old their downloaded data is.
    let generated_at = chrono::Utc::now();
    use chrono::Datelike;
    let version: i64 = format!("{:04}{:02}{:02}", generated_at.year(), generated_at.month(), generated_at.day()).parse().unwrap();
    write_json(
        &world_directory.join("data-version.json"),
        &serde_json::json!({
            // bytes is the decompressed size of download.json: when the static host serves it with
            // gzip/brotli, the transfer content-length is smaller and cannot be used as download total.
            "version": version,
            "date": generated_at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            "bytes": download_json.len(),
            "ndjson_bytes": ndjson.len(),
        }),
    );
}

/// Depth in slug segments of the deepest data.json and children.json (europe/spain/andalucia/malaga):
/// the nodes below live in the subtree.json of their ancestor at this depth. Keeps the deployment
/// at ~24k files instead of ~200k, while a page still downloads one small file. Keep in sync with
/// SUBTREE_DEPTH in packages/common.
pub const SUBTREE_DEPTH: usize = 4;

/// Replaces the data.json and children.json of the nodes deeper than SUBTREE_DEPTH by one
/// subtree.json per ancestor at that depth, mapping the slug relative to it to the node's data
/// (children are the entries one segment deeper). The emptied directories are removed; the ones
/// holding a feed.xml stay.
fn fold_subtrees(world_directory: &Path, download: &serde_json::Map<String, Value>) {
    let mut subtrees: BTreeMap<&str, serde_json::Map<String, Value>> = BTreeMap::new();
    let mut folded: Vec<&str> = Vec::new();
    for (slug, data) in download {
        let Some((cut, _)) = slug.match_indices('/').nth(SUBTREE_DEPTH - 1) else { continue };
        subtrees.entry(&slug[..cut]).or_default().insert(slug[cut + 1..].to_string(), data.clone());
        folded.push(slug);
    }
    // Deepest first, so a directory is empty once its children are gone
    folded.sort_by_key(|slug| std::cmp::Reverse(slug.matches('/').count()));
    for slug in folded {
        let directory = world_directory.join(slug);
        let _ = std::fs::remove_file(directory.join("data.json"));
        let _ = std::fs::remove_file(directory.join("children.json"));
        let _ = std::fs::remove_dir(&directory);
    }
    for (ancestor, subtree) in subtrees {
        write_json(&world_directory.join(ancestor).join("subtree.json"), &Value::Object(subtree));
    }
}

/// Recursive walk writing children.json and feed.xml in every directory (the `visit` closure).
fn visit(directory: &Path, slug: &str, groups: &[(String, Vec<rss::ChangesetEntry>)], download: &mut serde_json::Map<String, Value>) -> Option<Value> {
    let data_path = directory.join("data.json");
    let data = std::fs::read(&data_path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    // Every node records itself in the download dataset, the world root included (issue #580): the
    // app's local database must be able to serve every slug offline, and the root (the empty slug)
    // used to be missing since only parents inserted their children
    if let Some(data) = &data {
        download.insert(slug.to_string(), data.clone());
    }
    let mut child_dirs: Vec<String> = Vec::new();
    if let Ok(readable) = std::fs::read_dir(directory) {
        for entry in readable.flatten() {
            if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                child_dirs.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
    }
    child_dirs.sort();

    let mut children: serde_json::Map<String, Value> = serde_json::Map::new();
    for name in child_dirs {
        let child_slug = if slug.is_empty() { name.clone() } else { format!("{slug}/{name}") };
        if let Some(child_data) = visit(&directory.join(&name), &child_slug, groups, download) {
            children.insert(child_slug, child_data);
        }
    }

    // RSS feed of the recent changesets touching this subtree (issue #281): a post appears in
    // the feed of every subtree holding at least one of the changeset's elements. Posts are
    // rendered per feed with the paths relative to this region (issue #286).
    if !groups.is_empty() {
        let is_geographic = data.as_ref().and_then(|d| d.get("type").and_then(|t| t.as_str())) == Some("geographic");
        let fallback_title = {
            let relative = slug.strip_prefix("world/").or_else(|| slug.strip_prefix("world")).unwrap_or(slug);
            if relative.is_empty() { "Worldwide climbing".to_string() } else { relative.to_string() }
        };
        let title = if is_geographic {
            data.as_ref().and_then(|d| d.get("name")).and_then(|n| n.as_str()).map(String::from).unwrap_or(fallback_title)
        } else {
            data.as_ref().and_then(|d| d.get("tags")).and_then(|t| t.get("name")).and_then(|n| n.as_str()).map(String::from).unwrap_or(fallback_title)
        };
        let mut recent: Vec<rss::RecentItem> = Vec::new();
        for (key, group_entries) in groups {
            let here: Vec<rss::ChangesetEntry> = group_entries
                .iter()
                .filter(|entry| slug.is_empty() || entry.slug == slug || entry.slug.starts_with(&format!("{slug}/")))
                .cloned()
                .collect();
            if here.is_empty() {
                continue;
            }
            let changeset_id = key.strip_prefix("c:").and_then(|id| id.parse::<i64>().ok());
            if let Some(item) = rss::changeset_item_xml(changeset_id, &here, now_ms(), slug, Some(&title)) {
                recent.push(item);
            }
        }
        recent.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
        if !recent.is_empty() {
            let feed = rss::render_rss_feed(&title, slug, &recent[..recent.len().min(rss::RSS_MAX_ITEMS)]);
            let _ = std::fs::write(directory.join("feed.xml"), feed);
        }
    }

    write_json(&directory.join("children.json"), &Value::Object(children));
    data
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visit_records_every_node_in_the_download_dataset_including_the_root() {
        let dir = std::env::temp_dir().join("bloknote-visit-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("region/crag")).unwrap();
        std::fs::write(dir.join("data.json"), r#"{"type":"geographic","name":"world"}"#).unwrap();
        std::fs::write(dir.join("region/data.json"), r#"{"type":"geographic","name":"region"}"#).unwrap();
        std::fs::write(dir.join("region/crag/data.json"), r#"{"type":"way","id":1}"#).unwrap();

        let mut download = serde_json::Map::new();
        visit(&dir, "", &[], &mut download);

        for slug in ["", "region", "region/crag"] {
            assert!(download.contains_key(slug), "{slug} is missing from the download dataset");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn folds_the_nodes_below_the_subtree_depth_into_their_ancestor() {
        let dir = std::env::temp_dir().join(format!("bloknote-fold-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let deep = ["a", "a/b", "a/b/c", "a/b/c/d", "a/b/c/d/crag", "a/b/c/d/crag/route"];
        let mut download = serde_json::Map::new();
        for slug in deep {
            std::fs::create_dir_all(dir.join(slug)).unwrap();
            std::fs::write(dir.join(slug).join("data.json"), "{}").unwrap();
            std::fs::write(dir.join(slug).join("children.json"), "{}").unwrap();
            download.insert(slug.to_string(), serde_json::json!({ "name": slug }));
        }
        std::fs::write(dir.join("a/b/c/d/crag/feed.xml"), "<rss/>").unwrap();
        fold_subtrees(&dir, &download);

        assert!(dir.join("a/b/c/d/data.json").exists() && dir.join("a/b/c/d/children.json").exists());
        let subtree: Value = serde_json::from_slice(&std::fs::read(dir.join("a/b/c/d/subtree.json")).unwrap()).unwrap();
        assert_eq!(subtree, serde_json::json!({ "crag": { "name": "a/b/c/d/crag" }, "crag/route": { "name": "a/b/c/d/crag/route" } }));
        assert!(!dir.join("a/b/c/d/crag/data.json").exists() && !dir.join("a/b/c/d/crag/children.json").exists());
        // The feed keeps its directory, the emptied one is gone
        assert!(dir.join("a/b/c/d/crag/feed.xml").exists());
        assert!(!dir.join("a/b/c/d/crag/route").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
