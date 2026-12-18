//! Unit tests mirroring packages/climbing-data/src/osc.test.ts and rss.test.ts.

use std::collections::BTreeMap;

use serde_json::json;

use crate::osc::{apply_osc, parse_osc_reader, ElementIndex};
use crate::rss::{changeset_item_xml, describe_changes, describe_climbing_feature, render_rss_feed};
use crate::types::Obj;
use crate::util::{escape_xml, slugify, to_utc_string};

const OSC: &str = r#"<osm version="0.6" generator="mock">
<create>
  <node id="10" lat="48.4" lon="2.6" version="1" timestamp="2026-12-06T10:00:00Z" uid="5" user="Alice" changeset="123">
    <tag k="natural" v="cliff"/>
    <tag k="name" v="A &amp; B"/>
  </node>
  <way id="20" version="3" timestamp="2026-12-06T10:00:01Z" changeset="124">
    <nd ref="1"/><nd ref="2"/>
    <tag k="natural" v="cliff"/>
  </way>
  <relation id="30" version="2" timestamp="2026-12-06T10:00:02Z"/>
</create>
<modify>
  <node id="11" lat="1" lon="2" version="2" timestamp="2026-12-06T10:00:03Z"/>
  <way id="40" version="5" timestamp="2026-12-06T10:00:04Z" changeset="125">
    <nd ref="3"/>
    <tag k="highway" v="path"/>
  </way>
</modify>
<delete>
  <node id="12" version="4" timestamp="2026-12-06T10:00:05Z"/>
  <way id="50" version="1" timestamp="2026-12-06T10:00:06Z"/>
</delete>
</osm>"#;

fn is_cliff(tags: &BTreeMap<String, String>) -> bool {
    crate::cliffs::matches_world_cliffs_query(tags)
}

fn feature(id: i64, tags: &[(&str, &str)]) -> Obj {
    let mut el = json!({ "type": "node", "id": id, "lat": 48.4, "lon": 2.6 });
    let tags: serde_json::Map<String, serde_json::Value> =
        tags.iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
    el.as_object_mut().unwrap().insert("tags".into(), tags.into());
    el.as_object().cloned().unwrap()
}

fn entry(id: i64, version: i64, timestamp: &str, tags: &[(&str, &str)], slug: &str, path: &[&str]) -> crate::rss::ChangesetEntry {
    let mut el = feature(id, tags);
    el.insert("version".into(), json!(version));
    el.insert("timestamp".into(), json!(timestamp));
    el.insert("user".into(), json!("Alice"));
    crate::rss::ChangesetEntry {
        feature: el,
        slug: slug.to_string(),
        path: path.iter().map(|s| s.to_string()).collect(),
        changes: None,
    }
}

#[test]
fn parses_create_modify_and_delete_blocks() {
    let changes = parse_osc_reader(OSC.as_bytes());
    assert_eq!(changes.create.len(), 3);
    assert_eq!(changes.modify.len(), 2);
    assert_eq!(changes.remove.len(), 2);
    let node = &changes.create[0];
    assert_eq!(node.kind, "node");
    assert_eq!(node.id, 10);
    assert_eq!(node.version, 1);
    assert_eq!(node.tags.get("name").unwrap(), "A & B");
    assert_eq!(node.tags.get("natural").unwrap(), "cliff");
    let way = &changes.create[1];
    assert_eq!(way.kind, "way");
    assert_eq!(way.id, 20);
    assert_eq!(way.version, 3);
    let relation = &changes.create[2];
    assert_eq!(relation.kind, "relation");
    assert_eq!(changes.modify[0].id, 11);
    assert_eq!(changes.modify[0].version, 2);
    assert_eq!(changes.modify[1].id, 40);
    assert_eq!(changes.modify[1].version, 5);
    // Deletions only carry the identity and version of the element
    assert_eq!(changes.remove[0].kind, "node");
    assert_eq!(changes.remove[0].id, 12);
    assert_eq!(changes.remove[0].version, 4);
    assert_eq!(changes.remove[1].kind, "way");
    assert_eq!(changes.remove[1].id, 50);
}

#[test]
fn plans_refetches_for_matching_elements_and_prunes_the_others() {
    let elements: Vec<Obj> = [
        ("node", 11, 1),
        ("node", 12, 3),
        ("way", 40, 4),
        ("way", 60, 9),
    ]
    .iter()
    .map(|(kind, id, version)| json!({ "type": kind, "id": id, "version": version, "tags": { "natural": "cliff" } }))
    .map(|el| el.as_object().cloned().unwrap())
    .collect();
    let mut index = ElementIndex::new(elements);
    let mut refetch = BTreeMap::new();
    apply_osc(&mut index, &parse_osc_reader(OSC.as_bytes()), &is_cliff, &mut refetch);
    // Created and modified cliff elements wait for a coordinate re-fetch
    let mut keys: Vec<String> = refetch.keys().cloned().collect();
    keys.sort();
    assert_eq!(keys, vec!["node/10", "way/20"]);
    // node 11 was modified without its cliff tag anymore: pruned
    assert!(index.get("node/11").is_none());
    // node 12 deleted at version 4 while the cache holds version 3: pruned
    assert!(index.get("node/12").is_none());
    // way 40 was modified to lose its cliff tag (cache at version 4, diff at version 5): pruned
    assert!(index.get("way/40").is_none());
    // way 60 is not part of the diff: untouched
    assert!(index.get("way/60").is_some());
}

#[test]
fn ignores_deletions_of_unknown_or_newer_elements() {
    let el = json!({ "type": "node", "id": 12, "version": 5, "tags": { "natural": "cliff" } });
    let mut index = ElementIndex::new(vec![el.as_object().cloned().unwrap()]);
    let mut refetch = BTreeMap::new();
    apply_osc(&mut index, &parse_osc_reader(OSC.as_bytes()), &is_cliff, &mut refetch);
    assert_eq!(refetch.len(), 2);
    // node 12 was deleted at version 4 but the cache holds version 5: kept
    assert!(index.get("node/12").is_some());
}

#[test]
fn shares_identical_refetch_queries_and_retries_the_failures() {
    // The memo is process-global: unique query names keep the test independent of the others
    let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    let fetches = std::cell::Cell::new(0u32);
    let fail = std::cell::Cell::new(false);
    let fetch = || -> Result<Obj, String> {
        fetches.set(fetches.get() + 1);
        if fail.get() {
            Err("overpass down".to_string())
        } else {
            Ok(json!({ "elements": [] }).as_object().cloned().unwrap())
        }
    };
    // Identical queries of one build run share one response: the ~200 zone caches of a split
    // download must not each run their own Overpass query (issue #687)
    let query = format!("[out:json];memo-hit-{unique};");
    let first = crate::replication::memoized_refetch(&query, fetch).unwrap();
    let second = crate::replication::memoized_refetch(&query, fetch).unwrap();
    assert_eq!(first, second);
    assert_eq!(fetches.get(), 1);
    // A failed fetch is not memoized: the next caller retries
    let query = format!("[out:json];memo-fail-{unique};");
    fail.set(true);
    assert!(crate::replication::memoized_refetch(&query, fetch).is_err());
    fail.set(false);
    assert!(crate::replication::memoized_refetch(&query, fetch).is_ok());
    assert_eq!(fetches.get(), 3);
}

#[test]
fn escapes_xml_special_characters() {
    assert_eq!(escape_xml("A & B < \"C\" > 'D'"), "A &amp; B &lt; &quot;C&quot; &gt; &apos;D&apos;");
}

#[test]
fn describes_climbing_features_from_their_tags() {
    assert_eq!(describe_climbing_feature(&feature(1, &[("climbing", "route_bottom"), ("name", "X")])), "Route");
    assert_eq!(describe_climbing_feature(&feature(2, &[("climbing", "crag"), ("name", "X")])), "Crag");
    assert_eq!(describe_climbing_feature(&feature(3, &[("climbing", "boulder"), ("name", "X")])), "Boulder");
    assert_eq!(describe_climbing_feature(&feature(4, &[("natural", "cliff"), ("name", "X")])), "Cliff");
    assert_eq!(describe_climbing_feature(&feature(5, &[("name", "X")])), "Climbing feature");
}

#[test]
fn groups_the_elements_of_one_changeset_into_a_single_post() {
    let now = crate::util::parse_iso_ms("2026-11-23T12:00:00Z").unwrap();
    let entries = [
        entry(1, 1, "2026-11-20T10:00:00Z", &[("climbing", "route_bottom"), ("name", "La Marie Rose")], "world/europe/france/la-marie-rose", &["Europe", "France", "La Marie Rose"]),
        entry(2, 3, "2026-11-20T10:05:00Z", &[("climbing", "crag"), ("name", "Bas Cuvier")], "world/europe/france/bas-cuvier", &["Europe", "France", "Bas Cuvier"]),
    ];
    let item = changeset_item_xml(Some(12345), &entries, now, "world/europe/france", Some("France")).unwrap();
    assert!(item.xml.contains("<title>Alice created 1 route and modified 1 crag in France</title>"));
    assert!(item.xml.contains("isPermaLink=\"false\">osm-changeset-12345<"));
    assert!(item.xml.contains("<link>https://www.openstreetmap.org/changeset/12345</link>"));
    assert!(item.xml.contains("Fri, 20 Nov 2026 10:05:00 GMT"));
    assert!(item.xml.contains("November 20th, 2026"));
    assert!(item.xml.contains("See this changeset on OSM"));
}

#[test]
fn changes_of_route_parts_link_to_the_parent_route_page() {
    let now = crate::util::parse_iso_ms("2026-11-23T12:00:00Z").unwrap();
    // A via ferrata relation and its split segments: the parts carry positional slugs and have no
    // page, so their entries link to the parent route page
    let entries = [
        entry(1, 4, "2026-11-20T10:00:00Z", &[("route", "via_ferrata"), ("name", "Via")], "world/europe/france/via", &["Europe", "France", "Via"]),
        entry(2, 2, "2026-11-20T10:05:00Z", &[("highway", "via_ferrata"), ("name", "Via")], "world/europe/france/via/0", &["Europe", "France", "Via", "Via"]),
        entry(3, 1, "2026-11-20T10:05:00Z", &[("climbing", "route_bottom"), ("name", "Via")], "world/europe/france/via/0/0", &["Europe", "France", "Via", "Via", "Via"]),
    ];
    let item = changeset_item_xml(Some(12345), &entries, now, "world/europe/france", Some("France")).unwrap();
    let html = item.xml.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&amp;", "&");
    // Every Bloknote link of the post resolves to the route page, never to a part slug
    assert!(html.contains("<a href=\"https://ecstrema.github.io/bloknote/world/europe/france/via\">"));
    assert!(!html.contains("/via/0"));
}

#[test]
fn renders_the_changed_elements_as_a_tree_relative_to_the_subscribed_region() {
    let now = crate::util::parse_iso_ms("2026-11-23T12:00:00Z").unwrap();
    let entries = [
        entry(2, 4, "2026-11-20T10:05:00Z", &[("climbing", "crag"), ("name", "Blocs")], "world/quebec/laurentides/val-david/blocs", &["Québec", "Laurentides", "Val David", "Blocs"]),
        entry(3, 1, "2026-11-20T10:05:00Z", &[("climbing", "area"), ("name", "Les Hommes")], "world/quebec/laurentides/val-david/blocs/les-hommes", &["Québec", "Laurentides", "Val David", "Blocs", "Les Hommes"]),
    ];
    let item = changeset_item_xml(Some(12345), &entries, now, "world/quebec", Some("Quebec")).unwrap();
    let html = item.xml.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&amp;", "&");
    assert!(html.contains("<a href=\"https://www.openstreetmap.org/user/Alice\">Alice</a>"));
    assert!(html.contains("<a href=\"https://ecstrema.github.io/bloknote/world/quebec\">Quebec</a>"));
    // Added elements are green with a +, modified ones violet
    assert!(html.contains("<span style=\"color:#1a7f37\">+"));
    assert!(html.contains("<span style=\"color:#8250df\">"));
    // The tree is rooted at the subscribed region: paths are relative to it
    assert!(html.contains("Laurentides"));
}

#[test]
fn renders_a_complete_rss_document() {
    let now = crate::util::parse_iso_ms("2026-11-23T12:00:00Z").unwrap();
    let entries = [entry(1, 1, "2026-11-20T10:00:00Z", &[("climbing", "crag"), ("name", "X")], "world/x", &["X"])];
    let item = changeset_item_xml(Some(1), &entries, now, "", None).unwrap();
    let feed = render_rss_feed("Worldwide climbing", "", &[item]);
    assert!(feed.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<rss version=\"2.0\">\n  <channel>\n"));
    assert!(feed.contains("<title>Worldwide climbing</title>"));
    assert!(feed.ends_with("</rss>\n"));
}

#[test]
fn describes_changes_between_versions() {
    let previous = feature(1, &[("name", "X"), ("sport", "climbing")]);
    let mut el = feature(1, &[("name", "X")]);
    el.insert("version".into(), json!(2));
    el.insert("timestamp".into(), json!("2026-11-20T10:00:00Z"));
    assert_eq!(describe_changes(&previous, &el).unwrap(), "removed sport");
}

#[test]
fn formats_timestamps_like_javascript() {
    assert_eq!(to_utc_string(crate::util::parse_iso_ms("2026-11-20T10:05:00Z").unwrap()), "Fri, 20 Nov 2026 10:05:00 GMT");
    assert_eq!(crate::rss::format_day(crate::util::parse_iso_ms("2026-11-20T10:05:00Z").unwrap()), "November 20th, 2026");
    assert_eq!(crate::rss::format_day(crate::util::parse_iso_ms("2026-12-01T10:05:00Z").unwrap()), "December 1st, 2026");
    assert_eq!(crate::rss::format_day(crate::util::parse_iso_ms("2026-12-02T10:05:00Z").unwrap()), "December 2nd, 2026");
    assert_eq!(crate::rss::format_day(crate::util::parse_iso_ms("2026-12-03T10:05:00Z").unwrap()), "December 3rd, 2026");
    assert_eq!(crate::rss::format_day(crate::util::parse_iso_ms("2026-12-04T10:05:00Z").unwrap()), "December 4th, 2026");
}

#[test]
fn slugifies_like_the_boundary_package() {
    assert_eq!(slugify("Val David"), "val-david");
    assert_eq!(slugify("Côté Nord"), "cote-nord");
    assert_eq!(slugify("Fuß der Wand"), "fuss-der-wand");
    assert_eq!(slugify("Œuvre À Côté — the wall!"), "oeuvre-a-cote-the-wall");
    assert_eq!(slugify("Crête 2"), "crete-2");
    assert_eq!(slugify("Block'Out Lille"), "blockout-lille");
}

#[test]
fn point_in_polygon_matches_turf_semantics() {
    use crate::geo::{point_in_ring, RingHit};
    let square: Vec<(f64, f64)> = vec![(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)];
    assert!(matches!(point_in_ring(5.0, 5.0, &square), RingHit::Inside));
    assert!(matches!(point_in_ring(0.0, 0.0, &square), RingHit::Boundary));
    assert!(matches!(point_in_ring(5.0, 0.0, &square), RingHit::Boundary));
    assert!(matches!(point_in_ring(15.0, 5.0, &square), RingHit::Outside));
}

#[test]
fn matches_the_world_climbing_query_predicate() {
    use crate::world_points::matches_world_climbing_query;
    let tags = |values: &[(&str, &str)]| -> BTreeMap<String, String> {
        values.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    };
    assert!(matches_world_climbing_query(&tags(&[("sport", "climbing")])));
    assert!(matches_world_climbing_query(&tags(&[("climbing", "crag")])));
    assert!(matches_world_climbing_query(&tags(&[("climbing", "crag;boulder")])));
    assert!(matches_world_climbing_query(&tags(&[("climbing", "route_bottom")])));
    assert!(matches_world_climbing_query(&tags(&[("highway", "via_ferrata")])));
    assert!(!matches_world_climbing_query(&tags(&[("climbing", "route_bottomX")])));
    assert!(!matches_world_climbing_query(&tags(&[("sport", "hiking")])));
}

#[test]
fn decimates_geometry_evenly() {
    let points: Vec<[f64; 2]> = (0..10).map(|i| [i as f64, 0.0]).collect();
    let decimated = crate::cliffs::decimate_geometry(&points, 4).unwrap();
    assert_eq!(decimated, vec![[0.0, 0.0], [3.0, 0.0], [6.0, 0.0], [9.0, 0.0]]);
    assert_eq!(crate::cliffs::decimate_geometry(&points, 10).unwrap().len(), 10);
    assert!(crate::cliffs::decimate_geometry(&points[..1], 100).is_none());
}

#[test]
fn keeps_the_full_geometry_and_node_ids_of_cliff_ways() {
    let way = json!({
        "type": "way", "id": 70, "nodes": [11, 12, 13, 11],
        "tags": { "natural": "cliff", "name": "Big Cliff" },
        "geometry": [
            { "lon": 2.6, "lat": 48.4 },
            { "lon": 2.61, "lat": 48.41 },
            { "lon": 2.62, "lat": 48.4 },
            { "lon": 2.6, "lat": 48.4 }
        ]
    });
    let point = crate::cliffs::to_cliff_point(way.as_object().unwrap()).unwrap();
    // The full geometry and the node ids are kept: the app draws and edits from the static files
    // alone, without downloading anything from the OSM API (issue #473)
    assert_eq!(point.geometry.unwrap().len(), 4);
    assert_eq!(point.nodes.unwrap(), vec![11, 12, 13, 11]);
    assert_eq!(point.name.as_deref(), Some("Big Cliff"));
}

#[test]
fn rounds_cliff_coordinates_to_six_decimals() {
    // The regional cliffs.json files are the biggest per-visit download: coordinates beyond
    // ~1 cm of precision only bloat them (issues #519, #521)
    let way = json!({
        "type": "way", "id": 71, "nodes": [11, 12],
        "tags": { "natural": "cliff" },
        "geometry": [
            { "lon": 2.6000004, "lat": 48.400000123 },
            { "lon": 2.61000008, "lat": 48.41000008 }
        ]
    });
    let point = crate::cliffs::to_cliff_point(way.as_object().unwrap()).unwrap();
    // The representative point is the middle of the geometry
    assert_eq!(point.lon, 2.61);
    assert_eq!(point.lat, 48.41);
    assert_eq!(point.geometry.unwrap(), vec![[2.6, 48.4], [2.61, 48.41]]);
}

#[test]
fn merges_zone_caches_and_streams_them_back() {
    let directory = std::env::temp_dir().join(format!("data-gen-merge-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    let write_zone = |name: &str, timestamp: &str, elements: serde_json::Value| {
        std::fs::write(
            directory.join(format!("cliffs-{name}.json")),
            json!({ "version": 0.6, "osm3s": { "timestamp_osm_base": timestamp }, "elements": elements }).to_string(),
        )
        .unwrap();
    };
    write_zone(
        "a",
        "2026-12-13T10:00:00Z",
        json!([
            { "type": "node", "id": 1, "lat": 48.4, "lon": 2.6, "tags": { "natural": "cliff" } },
            { "type": "way", "id": 2, "nodes": [3, 4], "tags": { "natural": "cliff" }, "geometry": [{ "lon": 2.6, "lat": 48.4 }, { "lon": 2.61, "lat": 48.41 }] }
        ]),
    );
    // The second zone overlaps on node 1 (the last zone wins) and holds a newer timestamp; its
    // node 5 falls outside of every region
    write_zone(
        "b",
        "2026-12-13T11:00:00Z",
        json!([
            { "type": "node", "id": 1, "lat": 48.5, "lon": 2.7, "tags": { "natural": "cliff" } },
            { "type": "node", "id": 5, "lat": 48.6, "lon": 4.5, "tags": { "natural": "cliff" } }
        ]),
    );
    let output = directory.join("cliffs.json");
    crate::cliffs::merge_zone_caches(&["a".to_string(), "b".to_string()], &directory, &output).unwrap();

    // One element per line: the header carries the newest timestamp, and the streaming scan reads
    // the merged cache back with the last-zone-wins duplicates resolved
    assert_eq!(crate::cliffs::peek_timestamp(&output), "2026-12-13T11:00:00Z");
    assert!(crate::cliffs::is_streamable_cache(&output));
    let index = directory.join("hierarchy-index.json");
    std::fs::write(
        &index,
        json!({ "world": { "_bbox": { "x0": 0.0, "x1": 10.0, "y0": 40.0, "y1": 50.0 }, "testland": { "_bbox": { "x0": 2.0, "x1": 3.0, "y0": 48.0, "y1": 49.0 } } } }).to_string(),
    )
    .unwrap();
    let data = directory.join("data");
    std::fs::create_dir_all(data.join("world")).unwrap();
    std::fs::write(
        data.join("world/testland.geojson"),
        json!({ "type": "FeatureCollection", "features": [{ "type": "Feature", "properties": {}, "geometry": { "type": "Polygon", "coordinates": [[[2.0, 48.0], [2.0, 49.0], [3.0, 49.0], [3.0, 48.0], [2.0, 48.0]]] } }] }).to_string(),
    )
    .unwrap();
    let scan = crate::cliffs::scan_cliffs(&output, &index, &data).unwrap();
    assert_eq!(scan.timestamp, "2026-12-13T11:00:00Z");
    assert_eq!(scan.geometries.get(&2), Some(&vec![[2.6, 48.4], [2.61, 48.41]]));
    let points = &scan.by_region["world/testland"];
    assert_eq!(points.len(), 2);
    assert_eq!([points[0].lon, points[0].lat], [2.7, 48.5]);
    assert_eq!([points[1].lon, points[1].lat], [2.61, 48.41]);
    assert_eq!(scan.outside, 1);

    // A merged cache written by an older data-gen on one compact line is not streamable
    std::fs::write(&output, r#"{"version":0.6,"elements":[]}"#).unwrap();
    assert!(!crate::cliffs::is_streamable_cache(&output));

    std::fs::remove_dir_all(&directory).unwrap();
}

#[test]
fn bootstraps_at_most_the_cap_of_missing_zones() {
    let directory = std::env::temp_dir().join(format!("data-gen-select-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    // Two existing zones (y is the stalest) and ten missing ones: at most 8 of the missing zones
    // may be bootstrapped, and the existing zones keep their cheap diff update
    for (name, timestamp) in [("x", "2026-12-10T00:00:00Z"), ("y", "2026-12-09T00:00:00Z")] {
        std::fs::write(
            directory.join(format!("cliffs-{name}.json")),
            json!({ "version": 0.6, "osm3s": { "timestamp_osm_base": timestamp }, "elements": [] }).to_string(),
        )
        .unwrap();
    }
    let zone = |name: &str| (name.to_string(), "[out:json]".to_string(), directory.join(format!("cliffs-{name}.json")));
    let mut zone_paths = vec![zone("x"), zone("y")];
    for index in 0..10 {
        zone_paths.push(zone(&format!("m{index}")));
    }
    let selected = crate::cliffs::select_zone_updates(zone_paths, 8);
    let names: Vec<&str> = selected.iter().map(|(name, _, _)| name.as_str()).collect();
    // 8 missing zones bootstrapped + every existing zone, stalest first
    assert_eq!(names.len(), 10);
    assert_eq!(names.iter().filter(|name| name.starts_with('m')).count(), 8);
    assert_eq!(&names[8..], ["y", "x"]);

    std::fs::remove_dir_all(&directory).unwrap();
}

fn way(id: i64, nodes: &[i64], tags: &[(&str, &str)]) -> Obj {
    let mut el = json!({ "type": "way", "id": id, "nodes": nodes });
    let tags: serde_json::Map<String, serde_json::Value> =
        tags.iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
    el.as_object_mut().unwrap().insert("tags".into(), tags.into());
    el.as_object().cloned().unwrap()
}

fn elements(list: &[Obj]) -> crate::static_api::Elements {
    let mut order = Vec::new();
    let mut map = std::collections::HashMap::new();
    for el in list {
        let key = crate::types::el_key(el);
        if !map.contains_key(&key) {
            order.push(key.clone());
        }
        map.insert(key, el.clone());
    }
    crate::static_api::Elements { order, map }
}

#[test]
fn closed_ways_visit_each_tagged_node_once() {
    // A closed crag way repeats its first node: the tagged node must be emitted once, otherwise
    // it collides with itself and shows up as a duplicate path (issue #420)
    let node = feature(1, &[("climbing", "crag")]);
    let el = way(2, &[1, 3, 1], &[("climbing", "crag")]);
    let children = crate::static_api::children_of(&el, &elements(&[node, el.clone(), feature(3, &[])]));
    assert_eq!(children.len(), 1);
    assert_eq!(crate::types::el_id(&children[0]), 1);
}

fn relation(id: i64, tags: &[(&str, &str)], members: &[(&str, i64)]) -> Obj {
    let mut el = json!({
        "type": "relation",
        "id": id,
        "members": members.iter().map(|(kind, id)| json!({ "type": kind, "ref": id })).collect::<Vec<_>>(),
    });
    let tags: serde_json::Map<String, serde_json::Value> =
        tags.iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
    el.as_object_mut().unwrap().insert("tags".into(), tags.into());
    el.as_object().cloned().unwrap()
}

#[test]
fn route_elements_are_ways_and_route_grouping_relations() {
    let ferrata_relation = relation(1, &[("type", "route"), ("route", "via_ferrata"), ("climbing", "route"), ("name", "Via")], &[]);
    let multipitch = relation(2, &[("type", "route"), ("climbing", "route"), ("name", "Big wall")], &[]);
    let sector = relation(3, &[("type", "site"), ("climbing", "crag"), ("name", "Sector")], &[]);
    let ferrata_way = way(4, &[], &[("highway", "via_ferrata"), ("name", "Via")]);
    let route_way = way(5, &[], &[("climbing", "route"), ("name", "Route")]);
    let crag_way = way(6, &[], &[("climbing", "crag"), ("name", "Crag")]);
    assert!(crate::static_api::is_route_element(&ferrata_relation));
    assert!(crate::static_api::is_route_element(&multipitch));
    assert!(!crate::static_api::is_route_element(&sector));
    assert!(crate::static_api::is_route_element(&ferrata_way));
    assert!(crate::static_api::is_route_element(&route_way));
    assert!(!crate::static_api::is_route_element(&crag_way));
}

#[test]
fn children_of_a_route_get_positional_slugs() {
    use crate::static_api::{recursive_iterate, WalkEntry};
    // A route way named X with two route points named X: the points must not collide with the way
    // or each other; they are parts with positional slugs
    let bottom = feature(1, &[("climbing", "route_bottom"), ("name", "X")]);
    let top = feature(2, &[("climbing", "route_top"), ("name", "X")]);
    let route = way(3, &[1, 2], &[("climbing", "route"), ("name", "X")]);
    let mut counters = std::collections::HashMap::new();
    let mut out: Vec<Vec<WalkEntry>> = Vec::new();
    let els = elements(&[bottom, top, route.clone()]);
    recursive_iterate(
        &route,
        &els,
        &mut vec![WalkEntry { el: route.clone(), slug: "x".to_string(), part: false }],
        &mut counters,
        &mut out,
    );
    let entries: Vec<(&str, bool)> = out.iter().skip(1).map(|e| (e.last().unwrap().slug.as_str(), e.last().unwrap().part)).collect();
    assert_eq!(entries, vec![("0", true), ("1", true)]);
}

#[test]
fn segments_of_a_route_relation_and_their_points_get_positional_slugs() {
    use crate::static_api::{recursive_iterate, WalkEntry};
    let point = feature(1, &[("climbing", "route_bottom"), ("name", "Via")]);
    let segment1 = way(2, &[1], &[("highway", "via_ferrata"), ("name", "Via")]);
    let segment2 = way(3, &[], &[("highway", "via_ferrata"), ("name", "Via")]);
    let ferrata = relation(4, &[("type", "route"), ("route", "via_ferrata"), ("name", "Via")], &[("way", 2), ("way", 3)]);
    let mut counters = std::collections::HashMap::new();
    let mut out: Vec<Vec<WalkEntry>> = Vec::new();
    let els = elements(&[point, segment1, segment2, ferrata.clone()]);
    recursive_iterate(
        &ferrata,
        &els,
        &mut vec![WalkEntry { el: ferrata.clone(), slug: "via".to_string(), part: false }],
        &mut counters,
        &mut out,
    );
    let paths: Vec<String> = out
        .iter()
        .skip(1)
        .map(|entry| entry.iter().map(|walk| walk.slug.as_str()).collect::<Vec<_>>().join("/"))
        .collect();
    assert_eq!(paths, vec!["via/0", "via/0/0", "via/1"]);
    // Every walked element is a part: none of them carries a page
    assert!(out.iter().skip(1).all(|e| e.last().unwrap().part));
}

/// Helper of the issue #561 test: turns a json! value into an Obj element.
fn as_obj(value: serde_json::Value) -> Obj {
    value.as_object().cloned().unwrap()
}

/// The first member of a relation may hold no position (an empty relation, issue #561): the
/// representative coordinates fall back to the next members instead of losing the whole root.
#[test]
fn representative_coordinates_fall_back_to_later_members() {
    let empty_relation = as_obj(json!({
        "type": "relation", "id": 2, "members": [],
        "tags": { "sport": "climbing", "climbing": "area", "name": "Empty" },
    }));
    let placed_route = as_obj(json!({ "type": "node", "id": 3, "lat": 48.4, "lon": 2.6, "tags": {} }));
    let root = as_obj(json!({
        "type": "relation", "id": 1,
        "members": [
            { "type": "relation", "ref": 2, "role": "" },
            { "type": "node", "ref": 3, "role": "" },
        ],
        "tags": { "sport": "climbing", "climbing": "area", "name": "Root" },
    }));
    let els = elements(&[empty_relation, placed_route, root.clone()]);
    assert_eq!(
        crate::static_api::get_representative_coordinates(&root, &els),
        Some((2.6, 48.4))
    );

    // Every member is empty: no coordinates, and relation cycles must not recurse forever
    let cyclic_a = as_obj(json!({
        "type": "relation", "id": 4,
        "members": [{ "type": "relation", "ref": 5, "role": "" }],
        "tags": { "sport": "climbing", "name": "A" },
    }));
    let cyclic_b = as_obj(json!({
        "type": "relation", "id": 5,
        "members": [{ "type": "relation", "ref": 4, "role": "" }],
        "tags": { "sport": "climbing", "name": "B" },
    }));
    let els = elements(&[cyclic_a.clone(), cyclic_b]);
    assert_eq!(crate::static_api::get_representative_coordinates(&cyclic_a, &els), None);
}
