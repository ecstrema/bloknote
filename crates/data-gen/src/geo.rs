//! Point-in-polygon geolocation against the hierarchy index (reverse-geolocation.ts). The
//! polygon test matches @turf/boolean-point-in-polygon 7 (which delegates to point-in-polygon-hao):
//! a point on a ring boundary counts as inside, holes are subtracted.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::types::Obj;

pub const BOUNDARY_EXTENSION: &str = ".geojson";

type Ring = Vec<(f64, f64)>;

#[derive(Clone, Copy, PartialEq)]
pub enum RingHit {
    Outside,
    Boundary,
    Inside,
}

/// Even-odd ray casting with the boundary case resolved, like point-in-polygon-hao.
pub fn point_in_ring(x: f64, y: f64, ring: &Ring) -> RingHit {
    let n = ring.len();
    let mut inside = false;
    for i in 0..n {
        let (x1, y1) = ring[i];
        let (x2, y2) = ring[(i + 1) % n];
        // On-boundary test: the cross product is zero and the point is within the segment bounds
        let cross = (x2 - x1) * (y - y1) - (y2 - y1) * (x - x1);
        if cross == 0.0 && x >= x1.min(x2) && x <= x1.max(x2) && y >= y1.min(y2) && y <= y1.max(y2) {
            return RingHit::Boundary;
        }
        if (y1 > y) != (y2 > y) && x < (x2 - x1) * (y - y1) / (y2 - y1) + x1 {
            inside = !inside;
        }
    }
    if inside { RingHit::Inside } else { RingHit::Outside }
}

/// A polygon (outer ring + holes) or one polygon of a MultiPolygon.
struct Polygon {
    rings: Vec<Ring>,
}

impl Polygon {
    fn contains(&self, x: f64, y: f64) -> bool {
        match point_in_ring(x, y, &self.rings[0]) {
            RingHit::Boundary => true,
            RingHit::Outside => false,
            RingHit::Inside => !self.rings[1..].iter().any(|hole| point_in_ring(x, y, hole) == RingHit::Inside),
        }
    }
}

fn coordinates_to_ring(value: &Value) -> Option<Ring> {
    let ring = value.as_array()?;
    Some(ring.iter().filter_map(|p| {
        let pair = p.as_array()?;
        Some((pair.first()?.as_f64()?, pair.get(1)?.as_f64()?))
    }).collect())
}

/// Parses Polygon/MultiPolygon features out of a boundary GeoJSON file, skipping other geometries.
fn parse_boundary(bytes: &[u8]) -> Vec<Polygon> {
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else { return Vec::new() };
    let features: Vec<&Value> = match &value {
        v if v.get("type").and_then(|t| t.as_str()) == Some("FeatureCollection") => {
            v.get("features").and_then(|f| f.as_array()).map(|a| a.iter().collect()).unwrap_or_default()
        }
        v if v.get("type").and_then(|t| t.as_str()) == Some("Feature") => vec![v],
        v => vec![v],
    };
    let mut polygons = Vec::new();
    for feature in features {
        let geometry = feature.get("geometry").unwrap_or(feature);
        let geom_type = geometry.get("type").and_then(|t| t.as_str()).unwrap_or("");
        let coordinates = geometry.get("coordinates");
        match (geom_type, coordinates) {
            ("Polygon", Some(Value::Array(coords))) => {
                if let Some(rings) = polygon_rings(coords) {
                    polygons.push(Polygon { rings });
                }
            }
            ("MultiPolygon", Some(Value::Array(coords))) => {
                for polygon in coords {
                    if let Some(rings) = polygon_rings(polygon.as_array().unwrap_or(&Vec::new())) {
                        polygons.push(Polygon { rings });
                    }
                }
            }
            _ => {}
        }
    }
    polygons
}

fn polygon_rings(coords: &[Value]) -> Option<Vec<Ring>> {
    coords.iter().map(|ring| coordinates_to_ring(ring)).collect()
}

/// Finds the deepest region of the hierarchy holding a point (reverse-geolocation.ts ReverseGeolocator).
pub struct ReverseGeolocator {
    /// The tree with the bounding boxes and the children.
    index_root: Obj,
    /// Base directory where the world data is stored.
    data_dir: PathBuf,
    /// Translation id of each region by path, matching the order of regionNames() in app.
    region_ids: HashMap<String, u64>,
    /// LRU cache: boundary file path -> parsed polygons (each thread owns its own geolocator).
    cache: std::cell::RefCell<Vec<(String, std::rc::Rc<Vec<Polygon>>)>>,
    max_cache_size: usize,
}

impl ReverseGeolocator {
    pub fn new(index_path: &Path, data_dir: &Path, max_cache_size: usize) -> Self {
        let bytes =
            std::fs::read(index_path).unwrap_or_else(|e| panic!("Index file not found: {}: {e}", index_path.display()));
        let index_root = serde_json::from_slice::<Obj>(&bytes).expect("invalid hierarchy index");
        let mut geolocator = Self {
            index_root,
            data_dir: data_dir.to_path_buf(),
            region_ids: HashMap::new(),
            cache: std::cell::RefCell::new(Vec::new()),
            max_cache_size,
        };
        let mut next_id = 0u64;
        let root = geolocator.index_root.clone();
        geolocator.walk_region_ids(&root, "", &mut next_id);
        geolocator
    }

    fn walk_region_ids(&mut self, node: &Obj, prefix: &str, next_id: &mut u64) {
        for (key, child) in node {
            if key == "_bbox" {
                continue;
            }
            let path = if prefix.is_empty() { key.clone() } else { format!("{prefix}/{key}") };
            self.region_ids.insert(path.clone(), *next_id);
            *next_id += 1;
            if let Some(child) = child.as_object() {
                self.walk_region_ids(child, &path, next_id);
            }
        }
    }

    /// Every region path of the hierarchy, as ["world", ...] segments, including the regions no
    /// climb ever geolocated into: the static API keeps them in the tree so routes can be added
    /// to them from the app (issue #636). The region ids already carry the "world" root, since
    /// the hierarchy index is `{ world: ... }` — prepending it again doubled every path into
    /// world/world/... subtrees of the static API.
    pub fn region_paths(&self) -> Vec<Vec<String>> {
        self.region_ids
            .keys()
            .map(|path| path.split('/').map(str::to_string).collect())
            .collect()
    }

    /// Finds the deepest matching directory for a coordinate, as ["world", ...] segments.
    pub fn geolocate(&self, lon: f64, lat: f64) -> Option<Vec<String>> {
        let mut path = vec!["world".to_string()];
        self.geolocate_recursive(lon, lat, &mut path)
    }

    fn node_for_path<'a>(&'a self, path: &[String]) -> Option<&'a Obj> {
        let mut current = &self.index_root;
        for segment in path {
            current = current.get(segment)?.as_object()?;
        }
        Some(current)
    }

    fn geolocate_recursive(&self, lon: f64, lat: f64, path: &mut Vec<String>) -> Option<Vec<String>> {
        let node = self.node_for_path(path)?;
        // Fast prefilter using bounding boxes
        if let Some(bbox) = node.get("_bbox").and_then(|b| b.as_object()) {
            let num = |key: &str| bbox.get(key).and_then(|v| v.as_f64()).unwrap_or(0.0);
            if lon < num("x0") || lon > num("x1") || lat < num("y0") || lat > num("y1") {
                return None;
            }
        }
        // If we are inside the bounding box, check children recursively
        for (key, child) in node {
            if key == "_bbox" {
                continue;
            }
            if let Some(child) = child.as_object() {
                path.push(key.clone());
                let matched = self.geolocate_recursive(lon, lat, path);
                path.pop();
                let _ = child;
                if matched.is_some() {
                    return matched;
                }
            }
        }
        // Only the leaves have a precise polygon
        let is_leaf = !node.keys().any(|k| k != "_bbox");
        if is_leaf && self.check_polygon_contains(path, lon, lat) {
            return Some(path.clone());
        }
        // The point is inside the bounding box but not in the child itself: false positive
        None
    }

    fn check_polygon_contains(&self, path: &[String], lon: f64, lat: f64) -> bool {
        self.boundary_polygons(path).iter().any(|polygon| polygon.contains(lon, lat))
    }

    fn boundary_polygons(&self, path: &[String]) -> std::rc::Rc<Vec<Polygon>> {
        let relative = format!("{}{}", path.join("/"), BOUNDARY_EXTENSION);
        let mut cache = self.cache.borrow_mut();
        if let Some(position) = cache.iter().position(|(file, _)| *file == relative) {
            // Cache hit: move the item to the end to mark it as most recently used
            let entry = cache.remove(position);
            cache.push(entry);
            return cache.last().unwrap().1.clone();
        }
        let full_path = self.data_dir.join(&relative);
        let polygons = match std::fs::read(&full_path) {
            Ok(bytes) => std::rc::Rc::new(parse_boundary(&bytes)),
            Err(error) => {
                eprintln!("Error processing polygon for {relative}: {error}");
                std::rc::Rc::new(Vec::new())
            }
        };
        if cache.len() >= self.max_cache_size {
            cache.remove(0);
        }
        cache.push((relative, polygons.clone()));
        polygons
    }

    /// Name and translation id of a region (the path starts with "world").
    pub fn get_name(&self, path: &[String]) -> (Option<u64>, String) {
        (self.region_ids.get(&path.join("/")).copied(), path.last().cloned().unwrap_or_default())
    }

    /// Bounding box of a region, from the index (the path starts with "world").
    pub fn get_bbox(&self, path: &[String]) -> Option<&Value> {
        self.node_for_path(path)?.get("_bbox")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn region_paths_carry_the_world_root_only_once() {
        // The hierarchy index wraps the tree in a "world" root key (main.ts of
        // @bloknote/reverse-geocoding-data), so the region ids already start with it. The paths
        // must not gain a second "world" segment: that generated world/world/... subtrees of the
        // static API (regression of issue #636).
        let dir = std::env::temp_dir().join("bloknote-region-paths-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let index = dir.join("hierarchy-index.json");
        std::fs::write(
            &index,
            r#"{"world":{"_bbox":{"x0":-1,"x1":1,"y0":-1,"y1":1},"africa":{"_bbox":{"x0":-1,"x1":1,"y0":-1,"y1":1}},"europe":{"_bbox":{"x0":-1,"x1":1,"y0":-1,"y1":1},"france":{"_bbox":{"x0":-1,"x1":1,"y0":-1,"y1":1}}}}}"#,
        )
        .unwrap();

        let geolocator = ReverseGeolocator::new(&index, &dir, 1);
        let mut paths = geolocator.region_paths();
        paths.sort_by_key(|path| path.join("/"));

        assert_eq!(
            paths,
            vec![
                vec!["world".to_string()],
                vec!["world".to_string(), "africa".to_string()],
                vec!["world".to_string(), "europe".to_string()],
                vec!["world".to_string(), "europe".to_string(), "france".to_string()],
            ]
        );
        for path in &paths {
            assert_eq!(path[0], "world");
            assert!(!path[1..].contains(&"world".to_string()), "doubled world segment in {path:?}");
        }
    }
}

