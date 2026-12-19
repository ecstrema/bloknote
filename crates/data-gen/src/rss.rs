//! RSS feeds of recent OpenStreetMap changesets (rss.ts), ported for identical output.

use std::collections::BTreeMap;

use crate::types::{el_tag, el_type, Obj};
use crate::util::{encode_uri_component, escape_xml, now_ms, parse_iso_ms, to_utc_string};

/// Site root used to build feed and item links
pub const SITE_BASE_URL: &str = "https://bloknote.org";
/// OpenStreetMap website root, for element and contributor profile links
pub const OSM_BASE_URL: &str = "https://www.openstreetmap.org";
const COMMONS_WIKI_URL: &str = "https://commons.wikimedia.org/wiki";
const COMMONS_FILE_URL: &str = "https://commons.wikimedia.org/wiki/Special:FilePath";
/// Items added or edited less than this many days ago are included in the feeds
pub const RSS_RECENT_DAYS: i64 = 30;
/// Maximum number of items in a single feed
pub const RSS_MAX_ITEMS: usize = 100;
/// Maximum number of previous versions fetched at build time to describe changes (issue #222)
pub const RSS_CHANGES_FETCH_LIMIT: usize = 100;
/// Delay between two previous-version fetches, to stay polite with the OSM API
pub const RSS_CHANGES_FETCH_DELAY_MS: u64 = 150;
/// At most this many elements are listed in one changeset post
const RSS_ELEMENTS_PER_POST: usize = 15;
/// At most this many Commons photos are embedded in one changeset post
const RSS_IMAGES_PER_POST: usize = 4;
/// Color of added elements in the post tree (issue #286)
const RSS_ADDED_COLOR: &str = "#1a7f37";
/// Color of modified elements in the post tree (issue #286)
const RSS_MODIFIED_COLOR: &str = "#8250df";

const GRADE_TAG_PREFIX: &str = "climbing:grade:";

/// A recently changed climbing feature grouped into its changeset post (rss.ts ChangesetEntry).
#[derive(Clone)]
pub struct ChangesetEntry {
    pub feature: Obj,
    /// Slug of the subtree holding the element, relative to the world root
    pub slug: String,
    /// Display names of every named level from the world root down to the element (issue #286)
    pub path: Vec<String>,
    /// Summary of what changed since the previous version, when known (issue #222)
    pub changes: Option<String>,
}

/// A recently added or edited changeset post, ready to be rendered into the region feeds
pub struct RecentItem {
    /// Element last-edit timestamp, in ms since the epoch
    pub timestamp: i64,
    /// Pre-rendered RSS `<item>` XML
    pub xml: String,
}

/// Human-readable kind of a climbing feature, from its tags.
pub fn describe_climbing_feature(el: &Obj) -> String {
    let climbing: Vec<&str> = el_tag(el, "climbing").unwrap_or("").split(';').map(str::trim).collect();
    if climbing.iter().any(|v| matches!(*v, "route" | "route_bottom" | "route_top" | "route_start")) {
        return "Route".to_string();
    }
    if climbing.iter().any(|v| *v == "boulder" || *v == "bouldering") {
        return "Boulder".to_string();
    }
    if climbing.iter().any(|v| *v == "crag") {
        return "Crag".to_string();
    }
    if climbing.iter().any(|v| *v == "area") {
        return "Area".to_string();
    }
    if el_tag(el, "natural") == Some("cliff") {
        return "Cliff".to_string();
    }
    if matches!(el_tag(el, "leisure"), Some("sports_centre") | Some("pitch")) {
        return "Gym".to_string();
    }
    "Climbing feature".to_string()
}

/// Whether the element is named and recent enough to be rendered into the feeds.
pub fn is_recent_item(el: &Obj, now: i64) -> bool {
    let Some(name) = el_tag(el, "name") else { return false };
    if name.is_empty() {
        return false;
    }
    let Some(timestamp) = el.get("timestamp").and_then(|t| t.as_str()).and_then(parse_iso_ms) else {
        return false;
    };
    now - timestamp <= RSS_RECENT_DAYS * 24 * 60 * 60 * 1000
}

/// Human-readable summary of the tag changes between two versions of an element.
fn describe_tag_changes(previous: &Obj, el: &Obj) -> Option<String> {
    fn tags(el: &Obj) -> BTreeMap<String, Option<String>> {
        el.get("tags")
            .and_then(|t| t.as_object())
            .map(|tags| tags.iter().map(|(k, v)| (k.clone(), v.as_str().map(String::from))).collect())
            .unwrap_or_default()
    }
    let before = tags(previous);
    let after = tags(el);
    let mut changes: Vec<String> = Vec::new();
    for key in before.keys().chain(after.keys()).collect::<std::collections::BTreeSet<&String>>().into_iter() {
        let from = before.get(key).cloned().flatten();
        let to = after.get(key).cloned().flatten();
        if from == to {
            continue;
        }
        // Typographic quotes: the whole description is escaped again, straight quotes would double-escape
        match (from, to) {
            (None, Some(to)) => changes.push(format!("set {key} to \u{201c}{to}\u{201d}")),
            (Some(_), None) => changes.push(format!("removed {key}")),
            (Some(from), Some(to)) => changes.push(format!("changed {key} from \u{201c}{from}\u{201d} to \u{201c}{to}\u{201d}")),
            (None, None) => {}
        }
    }
    if changes.is_empty() {
        return None;
    }
    let shown = changes.iter().take(4).cloned().collect::<Vec<_>>().join(", ");
    Some(if changes.len() > 4 { format!("{shown}, and {} more tags", changes.len() - 4) } else { shown })
}

/// Human-readable summary of the geometry change between two versions of an element.
fn describe_geometry_change(previous: &Obj, el: &Obj) -> Option<String> {
    let kind = el_type(el);
    if kind == "node" && el_type(previous) == "node" {
        let num = |el: &Obj, key: &str| el.get(key).and_then(|v| v.as_f64()).unwrap_or(0.0);
        let d_lat = (num(el, "lat") - num(previous, "lat")) * std::f64::consts::PI / 180.0;
        let d_lon = (num(el, "lon") - num(previous, "lon")) * std::f64::consts::PI / 180.0;
        let meters = 2.0
            * 6_371_000.0
            * ((d_lat / 2.0).sin().powi(2)
                + (num(previous, "lat") * std::f64::consts::PI / 180.0).cos()
                    * (num(el, "lat") * std::f64::consts::PI / 180.0).cos()
                    * (d_lon / 2.0).sin().powi(2))
                .sqrt()
                .asin();
        if meters >= 0.1 {
            return Some(if meters < 1000.0 {
                format!("moved {} m", meters.round() as i64)
            } else {
                format!("moved {:.1} km", meters / 1000.0)
            });
        }
        return None;
    }
    if kind == "way" && el_type(previous) == "way" {
        return if previous.get("nodes") == el.get("nodes") { None } else { Some("node list changed".to_string()) };
    }
    if kind == "relation" && el_type(previous) == "relation" {
        return if previous.get("members") == el.get("members") { None } else { Some("member list changed".to_string()) };
    }
    None
}

/// The change summary between two versions, without the wrapping paragraph (issues #222 and #281).
pub fn describe_changes(previous: &Obj, el: &Obj) -> Option<String> {
    describe_tag_changes(previous, el).or_else(|| describe_geometry_change(previous, el))
}

/// The kind counts of the created or modified entries, e.g. "2 routes, 1 crag and 3 boulders".
fn counted_kinds(entries: &[ChangesetEntry], created: bool) -> Option<String> {
    let mut counts: Vec<(String, usize)> = Vec::new();
    for entry in entries {
        if (crate::types::el_version(&entry.feature) == 1) != created {
            continue;
        }
        let kind = describe_climbing_feature(&entry.feature);
        match counts.iter_mut().find(|(k, _)| *k == kind) {
            Some((_, n)) => *n += 1,
            None => counts.push((kind, 1)),
        }
    }
    if counts.is_empty() {
        return None;
    }
    let parts: Vec<String> =
        counts.iter().map(|(kind, n)| format!("{n} {}{}", kind.to_lowercase(), if *n == 1 { "" } else { "s" })).collect();
    Some(if parts.len() == 1 {
        parts[0].clone()
    } else {
        format!("{} and {}", parts[..parts.len() - 1].join(", "), parts[parts.len() - 1])
    })
}

/// Formats a timestamp like "December 12th, 2026" (issue #286).
pub fn format_day(timestamp: i64) -> String {
    use chrono::Datelike;
    let months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    let date = chrono::DateTime::from_timestamp_millis(timestamp).unwrap();
    let day = date.day();
    let suffix = if day % 10 == 1 && day != 11 {
        "st"
    } else if day % 10 == 2 && day != 12 {
        "nd"
    } else if day % 10 == 3 && day != 13 {
        "rd"
    } else {
        "th"
    };
    format!("{} {day}{suffix}, {}", months[date.month0() as usize], date.year())
}

/// "val-david-2" → "Val David 2", a fallback for area names missing from the paths.
fn prettify_slug_segment(segment: &str) -> String {
    segment
        .split('-')
        .filter(|s| !s.is_empty())
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Percent-encodes a Commons file title for a URL, keeping the "File:" prefix raw.
fn encode_commons_title(file: &str) -> String {
    match file.find(':') {
        None => encode_uri_component(file),
        Some(colon) => format!("{}{}", &file[..=colon], encode_uri_component(&file[colon + 1..])),
    }
}

/// File page and direct image URLs for each file listed in a wikimedia_commons tag (; separated).
fn commons_files(value: Option<&str>) -> Vec<(String, String)> {
    value
        .unwrap_or("")
        .split(';')
        .map(str::trim)
        .filter(|file| !file.is_empty())
        .map(|file| {
            (
                format!("{COMMONS_WIKI_URL}/{}", encode_commons_title(file)),
                format!("{COMMONS_FILE_URL}/{}?width=480", encode_commons_title(file)),
            )
        })
        .collect()
}

/// The page a feed node links to: route parts of the tree carry positional slugs (`ferrata/0/1`)
/// and have no page of their own, so their change links to the nearest ancestor page, the parent
/// route (issue #280).
fn page_slug(slug: &str) -> &str {
    let mut slug = slug;
    while slug
        .rsplit('/')
        .next()
        .is_some_and(|segment| !segment.is_empty() && segment.bytes().all(|byte| byte.is_ascii_digit()))
    {
        slug = match slug.rfind('/') {
            Some(position) => &slug[..position],
            None => "",
        };
    }
    slug
}

/// A clickable link to the Bloknote page of a tree node.
fn node_link(segment: &str, slug: &str, name: Option<&str>) -> String {
    let name = name.map(String::from).unwrap_or_else(|| prettify_slug_segment(segment));
    format!("<a href=\"{}\">{}</a>", escape_xml(&format!("{SITE_BASE_URL}/world/{}", page_slug(slug))), escape_xml(&name))
}

/// The details of one changed element, as a plain list (issue #390).
fn entry_details(entry: &ChangesetEntry) -> String {
    let feature = &entry.feature;
    let kind = describe_climbing_feature(feature);
    let tags: BTreeMap<String, String> = feature
        .get("tags")
        .and_then(|t| t.as_object())
        .map(|t| t.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string()))).collect())
        .unwrap_or_default();
    let grade = tags.iter().find(|(key, _)| key.starts_with(GRADE_TAG_PREFIX)).map(|(_, v)| v.clone());
    let summary = entry
        .changes
        .clone()
        .unwrap_or_else(|| {
            tags.iter()
                .filter(|(key, _)| *key != "name")
                .map(|(key, value)| format!("{key}: {value}"))
                .collect::<Vec<_>>()
                .join(", ")
        });
    let mut items = vec![match grade {
        Some(grade) => format!("{kind} graded {grade}"),
        None => kind,
    }];
    if !summary.is_empty() {
        items.push(summary);
    }
    if items.is_empty() {
        String::new()
    } else {
        format!("<ul>{}</ul>", items.iter().map(|item| format!("<li>{}</li>", escape_xml(item))).collect::<String>())
    }
}

/// One node of the changeset post tree: an area of the region, optionally a changed element.
struct PostTreeNode {
    segment: String,
    slug: String,
    name: Option<String>,
    entry: Option<ChangesetEntry>,
    children: Vec<(String, PostTreeNode)>,
}

impl PostTreeNode {
    fn new(segment: &str, slug: &str) -> Self {
        Self { segment: segment.to_string(), slug: slug.to_string(), name: None, entry: None, children: Vec::new() }
    }

    fn child(&mut self, segment: &str) -> &mut PostTreeNode {
        if let Some(position) = self.children.iter().position(|(key, _)| key == segment) {
            return &mut self.children[position].1;
        }
        let slug = if self.slug.is_empty() { segment.to_string() } else { format!("{}/{}", self.slug, segment) };
        self.children.push((segment.to_string(), PostTreeNode::new(segment, &slug)));
        let last = self.children.len() - 1;
        &mut self.children[last].1
    }
}

/// Builds the tree of changed elements below `feed_slug` (issue #286): the slugs of the entries
/// define the hierarchy, and the display names of the intermediate (unmodified) areas come from
/// the element paths — the entries below them carry their names.
fn build_post_tree(entries: &[ChangesetEntry], feed_slug: &str) -> PostTreeNode {
    let mut root = PostTreeNode::new("", feed_slug);
    let feed_depth = if feed_slug.is_empty() { 0 } else { feed_slug.split('/').count() };
    for entry in entries {
        let relative = if feed_slug.is_empty() {
            entry.slug.clone()
        } else {
            entry.slug.strip_prefix(&format!("{feed_slug}/")).unwrap_or("").to_string()
        };
        let mut node = &mut root;
        for (index, segment) in relative.split('/').filter(|s| !s.is_empty()).enumerate() {
            let display = entry.path.get(feed_depth + index).cloned().unwrap_or_else(|| prettify_slug_segment(segment));
            let child = node.child(segment);
            if child.name.is_none() {
                child.name = Some(display);
            }
            node = child;
        }
        node.entry = Some(entry.clone());
        if let Some(name) = el_tag(&entry.feature, "name") {
            node.name = Some(name.to_string());
        }
    }
    root
}

/// Renders one changed element: green "+Name" when added, violet "Name" when modified (issue #286).
fn render_entry(entry: &ChangesetEntry) -> String {
    let created = crate::types::el_version(&entry.feature) == 1;
    let color = if created { RSS_ADDED_COLOR } else { RSS_MODIFIED_COLOR };
    let name = el_tag(&entry.feature, "name").unwrap_or("");
    let link =
        format!("<a href=\"{}\">{}</a>", escape_xml(&format!("{SITE_BASE_URL}/world/{}", page_slug(&entry.slug))), escape_xml(name));
    format!("<span style=\"color:{color}\">{}{link}</span> {}", if created { "+" } else { "" }, entry_details(entry))
}

/// Renders one node of the post tree: unmodified areas are compacted on a single line (issue #286).
fn render_post_node(node: &PostTreeNode) -> String {
    let mut chain: Vec<String> = Vec::new();
    let mut current = node;
    while current.entry.is_none() && current.children.len() == 1 {
        chain.push(node_link(&current.segment, &current.slug, current.name.as_deref()));
        current = &current.children[0].1;
    }
    let label = match &current.entry {
        Some(entry) => render_entry(entry),
        None => node_link(&current.segment, &current.slug, current.name.as_deref()),
    };
    let mut html = String::from("<li>");
    if !chain.is_empty() {
        html.push_str(&chain.join(" &gt; "));
        html.push_str(" &gt; ");
    }
    html.push_str(&label);
    if !current.children.is_empty() {
        html.push_str(&format!("<ul>{}</ul>", current.children.iter().map(|(_, child)| render_post_node(child)).collect::<String>()));
    }
    format!("{html}</li>")
}

///
/// Renders one RSS <item> per OpenStreetMap changeset (issue #281) as a verbose hierarchical tree
/// (issue #286). Only the elements inside `feed_slug` are listed, and all paths start at the
/// subscribed region. Entries must already be filtered by is_recent_item.
pub fn changeset_item_xml(changeset_id: Option<i64>, entries: &[ChangesetEntry], now: i64, feed_slug: &str, feed_name: Option<&str>) -> Option<RecentItem> {
    // Slugs are relative to the world root, but callers may pass "world/"-prefixed ones: normalize
    fn clean(slug: &str) -> &str {
        slug.strip_prefix("world/").unwrap_or(slug)
    }
    let feed = clean(feed_slug);
    let normalized: Vec<ChangesetEntry> = entries
        .iter()
        .filter(|entry| feed.is_empty() || clean(&entry.slug) == feed || clean(&entry.slug).starts_with(&format!("{feed}/")))
        .map(|entry| ChangesetEntry { slug: clean(&entry.slug).to_string(), ..entry.clone() })
        .collect();
    if normalized.is_empty() {
        return None;
    }
    let timestamp = normalized.iter().filter_map(|entry| parse_iso_ms(entry.feature.get("timestamp")?.as_str()?)).max()?;
    if now - timestamp > RSS_RECENT_DAYS * 24 * 60 * 60 * 1000 {
        return None;
    }
    let user = normalized
        .iter()
        .find_map(|entry| entry.feature.get("user").and_then(|u| u.as_str()))
        .map(String::from);
    let author = user.clone().unwrap_or_else(|| "An anonymous editor".to_string());
    let first = &normalized[0].feature;
    let guid = match changeset_id {
        Some(id) => format!("osm-changeset-{id}"),
        None => format!("osm-{}-{}-v{}", el_type(first), crate::types::el_id(first), crate::types::el_version(first)),
    };
    let link = match changeset_id {
        Some(id) => format!("{OSM_BASE_URL}/changeset/{id}"),
        None => format!("{OSM_BASE_URL}/{}/{}", el_type(first), crate::types::el_id(first)),
    };
    let created_kinds = counted_kinds(&normalized, true);
    let updated_kinds = counted_kinds(&normalized, false);
    let mut actions: Vec<String> = Vec::new();
    if let Some(created) = created_kinds {
        actions.push(format!("created {created}"));
    }
    if let Some(updated) = updated_kinds {
        actions.push(format!("modified {updated}"));
    }
    let actions_joined = actions.join(" and ");
    let region = feed_name
        .map(String::from)
        .unwrap_or_else(|| if feed.is_empty() { "worldwide climbing".to_string() } else { prettify_slug_segment(feed.split('/').next_back().unwrap()) });
    let title = format!("{author} {actions_joined} in {region}");

    let shown = &normalized[..normalized.len().min(RSS_ELEMENTS_PER_POST)];
    let profile_link = match &user {
        Some(user) => format!("<a href=\"{}\">{}</a>", escape_xml(&format!("{OSM_BASE_URL}/user/{}", encode_uri_component(user))), escape_xml(&author)),
        None => escape_xml(&author),
    };
    let mut paragraphs: Vec<String> = Vec::new();
    paragraphs.push(format!(
        "<p>{profile_link} {} in <a href=\"{}\">{}</a> on {}.</p>",
        escape_xml(&actions_joined),
        escape_xml(&format!("{SITE_BASE_URL}/world/{feed}")),
        escape_xml(&region),
        escape_xml(&format_day(timestamp))
    ));
    let tree = build_post_tree(shown, feed);
    paragraphs.push(format!("<ul>{}</ul>", tree.children.iter().map(|(_, child)| render_post_node(child)).collect::<String>()));
    if normalized.len() > shown.len() {
        paragraphs.push(format!("<p>{}</p>", escape_xml(&format!("and {} more elements", normalized.len() - shown.len()))));
    }
    let mut images: Vec<(String, String, String)> = Vec::new(); // (image, page, name) keyed by image URL
    for entry in &normalized {
        for (page, image) in commons_files(el_tag(&entry.feature, "wikimedia_commons")) {
            if !images.iter().any(|(key, _, _)| *key == image) {
                let name = el_tag(&entry.feature, "name").unwrap_or("climbing feature").to_string();
                images.push((image.clone(), page, name));
            }
        }
    }
    for (image, page, name) in images.into_iter().take(RSS_IMAGES_PER_POST) {
        paragraphs.push(format!(
            "<p><a href=\"{}\"><img src=\"{}\" alt=\"{}\" width=\"480\"/></a></p>",
            escape_xml(&page),
            escape_xml(&image),
            escape_xml(&format!("Photo of {name}"))
        ));
    }
    paragraphs.push(format!(
        "<p><a href=\"{}\">{}</a></p>",
        escape_xml(&link),
        if changeset_id.is_some() { "See this changeset on OSM" } else { "Details on OpenStreetMap" }
    ));

    let xml = format!(
        "    <item>\n      <title>{}</title>\n      <link>{}</link>\n      <guid isPermaLink=\"false\">{}</guid>\n      <pubDate>{}</pubDate>\n      <description>{}</description>\n    </item>",
        escape_xml(&title),
        escape_xml(&link),
        escape_xml(&guid),
        to_utc_string(timestamp),
        escape_xml(&paragraphs.join(""))
    );
    Some(RecentItem { timestamp, xml })
}

/// Renders a complete RSS 2.0 document for a region feed.
pub fn render_rss_feed(title: &str, slug: &str, items: &[RecentItem]) -> String {
    let clean_slug = slug.strip_prefix("world/").unwrap_or(slug);
    let link = format!("{SITE_BASE_URL}/world/{clean_slug}");
    let last_build_date = items.first().map(|item| item.timestamp).unwrap_or_else(now_ms);
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<rss version=\"2.0\">\n  <channel>\n    <title>{}</title>\n    <link>{}</link>\n    <description>{}</description>\n    <lastBuildDate>{}</lastBuildDate>\n    <generator>bloknote climbing-data-gen</generator>\n    <ttl>1440</ttl>\n{}{}\n  </channel>\n</rss>\n",
        escape_xml(title),
        escape_xml(&link),
        escape_xml(&format!("Recently added or edited climbing routes and crags in {title}, from OpenStreetMap data")),
        to_utc_string(last_build_date),
        items.iter().map(|item| item.xml.clone()).collect::<Vec<_>>().join("\n"),
        if !items.is_empty() { "\n" } else { "" }
    )
}
