//! Overpass climbing query and its tag predicate (world-points.ts). The boundary editor keeps its
//! own TypeScript copy (`packages/app/src/routes/edit-map/world-points.ts`): keep the two in sync.

use std::collections::BTreeMap;

/// The output statements of the climbing query over its `.all` set, shared with the diff
/// re-fetches: every element comes with its center, except the via ferrata ways, which come with
/// their geometry so the map places them at their start point (issue #712).
pub const WORLD_CLIMBING_OUTPUT: &str =
    "(way.all[\"highway\"=\"via_ferrata\"];way.all[\"climbing\"=\"via_ferrata\"];)->.ferratas;(.all; - .ferratas;);out center meta;.ferratas out geom meta;";

/// Worldwide climbing query, kept current with the OSM replication diffs. Tag regexes make
/// Overpass queries extremely slow (issue #421): every `climbing=*` value is downloaded instead,
/// and [`matches_world_climbing_query`] filters the relevant ones locally.
pub fn world_climbing_query() -> String {
    format!(
        "\n[out:json][timeout:600];\n(\n  nwr[\"sport\"=\"climbing\"];\n  nwr[\"climbing\"];\n  nwr[\"highway\"=\"via_ferrata\"];\n)->.all;\n{WORLD_CLIMBING_OUTPUT}\n"
    )
}

/// Predicate matching the tags of the elements kept from the climbing query (world-points.ts):
/// it locally filters the wide download (issue #421) and selects the created and modified
/// elements of the OSM replication diffs (issue #416).
pub fn matches_world_climbing_query(tags: &BTreeMap<String, String>) -> bool {
    if tags.get("sport").map(String::as_str) == Some("climbing") {
        return true;
    }
    let climbing = tags.get("climbing").map(String::as_str).unwrap_or("");
    if climbing_matches(climbing) {
        return true;
    }
    tags.get("highway").map(String::as_str) == Some("via_ferrata")
}

fn climbing_matches(climbing: &str) -> bool {
    const VALUES: [&str; 9] = [
        "area", "crag", "boulder", "route_bottom", "bolt", "route_top", "route", "abseil_route", "via_ferrata",
    ];
    VALUES.iter().any(|v| climbing == *v || climbing.strip_prefix(v).map(|rest| rest.starts_with(';')).unwrap_or(false))
}

/// Playground climbing walls are equipment, not climbing destinations (issues #258, #262).
pub fn is_playground_climbing(tags: &BTreeMap<String, String>) -> bool {
    tags.contains_key("playground") || tags.get("leisure").map(String::as_str) == Some("playground")
}
