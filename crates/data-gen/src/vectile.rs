//! Vector tiles and PMTiles archives for the cliff data (issue #616).
//!
//! Every cliff of the world is tiled into one `world/cliffs.pmtiles` archive: the map fetches only
//! the tiles of its viewport through HTTP range requests (cached block by block by the service
//! worker), and the editable geometry (with the node ids) travels in the tile properties.
//!
//! Both formats are written by hand to keep the pipeline free of external tools: Mapbox Vector
//! Tile (spec 2.1) protobufs and the PMTiles v3 archive layout. The implementations are checked
//! against the reference JS reader (the `pmtiles` npm package) in the unit tests.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::Path;

use crate::types::CliffPoint;

/// MVT tile extent: 4096 units per tile (the ecosystem convention)
const EXTENT: i32 = 4096;
/// Tile zoom written to the archive: the map overzooms above it (a z14 tile is ~0.6 m per extent
/// unit at the equator, and the layers only show at high zoom), so one zoom keeps the archives
/// small
const TILE_ZOOM: u8 = 14;
/// Tile buffer around the tile bounds, in extent units: lines crossing a border stay visible in
/// both tiles
const TILE_BUFFER: i32 = 64;
/// Compressed size above which the root directory is split into leaf directories
const ROOT_DIRECTORY_LIMIT: usize = 12_000;
/// Entries per leaf directory when the root overflows
const LEAF_DIRECTORY_ENTRIES: usize = 2048;

// ---------------------------------------------------------------------------------------------
// Varints and zigzag (LEB128, MVT signed coordinates)
// ---------------------------------------------------------------------------------------------

fn write_varint(buf: &mut Vec<u8>, mut value: u64) {
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        buf.push(byte);
        if value == 0 {
            return;
        }
    }
}

fn zigzag(value: i32) -> u64 {
    ((value << 1) ^ (value >> 31)) as u32 as u64
}

/// Length-delimited protobuf field header (field number, wire type 2)
fn write_field(buf: &mut Vec<u8>, field: u32) {
    write_varint(buf, ((field << 3) | 2) as u64);
}

fn write_varint_field(buf: &mut Vec<u8>, field: u32, value: u64) {
    write_varint(buf, ((field << 3) | 0) as u64);
    write_varint(buf, value);
}

// ---------------------------------------------------------------------------------------------
// Web-mercator tile math
// ---------------------------------------------------------------------------------------------

/// Tile id of a z/x/y tile in the PMTiles Hilbert order, matching `zxyToTileId` of the reference
/// JS implementation (verified against it in the tests). The intermediate rotations go through
/// signed arithmetic like the JS original, whose bitwise ops wrap at 32 bits.
pub fn zxy_to_tile_id(z: u8, x: u32, y: u32) -> u64 {
    if z == 0 {
        return 0;
    }
    let n = 1u64 << z;
    let mut id: i64 = ((n * n - 1) / 3) as i64;
    let mut x = x as i64;
    let mut y = y as i64;
    let mut bit: i64 = 1 << (z - 1);
    let mut shift: i64 = (z - 1) as i64;
    while bit > 0 {
        let rx = x & bit;
        let ry = y & bit;
        id += ((3 * rx) ^ ry) * (1i64 << shift);
        // The reference's rotate(a, x, y, rx, ry)
        if ry == 0 {
            if rx != 0 {
                x = bit - 1 - x;
                y = bit - 1 - y;
            }
            std::mem::swap(&mut x, &mut y);
        }
        bit >>= 1;
        shift -= 1;
    }
    id as u64
}

/// Northern edge latitude of the tile row `y` at zoom `z` (web mercator, degrees). Row `y`
/// spans from this edge down to `tile_lat_north(z, y + 1)`.
fn tile_lat_north(z: u8, y: u32) -> f64 {
    let n = f64::from(1u32 << z);
    let mercator = std::f64::consts::PI * (1.0 - 2.0 * y as f64 / n);
    mercator.sinh().atan().to_degrees()
}

/// Tile column of a longitude at zoom `z` (float, before flooring)
fn lon_to_tile_x(z: u8, lon: f64) -> f64 {
    (lon + 180.0) / 360.0 * f64::from(1u32 << z)
}

/// Tile row of a latitude at zoom `z` (float, before flooring)
fn lat_to_tile_y(z: u8, lat: f64) -> f64 {
    let lat = lat.clamp(-85.051_128_78, 85.051_128_78);
    let rad = lat.to_radians();
    let y = (1.0 - (rad.tan() + 1.0 / rad.cos()).ln() / std::f64::consts::PI) / 2.0;
    y * f64::from(1u32 << z)
}
// ---------------------------------------------------------------------------------------------
// MVT encoding (one layer named "cliffs" per tile)
// ---------------------------------------------------------------------------------------------

const KEY_REF: &str = "ref";
const KEY_NAME: &str = "name";
const KEY_NODES: &str = "nodes";
const KEY_GEOM: &str = "geom";
const LAYER_NAME: &str = "cliffs";

struct MvtTile {
    features: Vec<u8>,
    keys: Vec<&'static str>,
    /// Serialized Value messages, indexed together with the keys
    values: Vec<Vec<u8>>,
    value_index: std::collections::HashMap<String, u32>,
}

impl MvtTile {
    fn new() -> Self {
        Self { features: Vec::new(), keys: Vec::new(), values: Vec::new(), value_index: std::collections::HashMap::new() }
    }

    fn value_index(&mut self, value: &str) -> u32 {
        if let Some(&index) = self.value_index.get(value) {
            return index;
        }
        let index = self.values.len() as u32;
        let mut encoded = Vec::new();
        write_field(&mut encoded, 1);
        write_varint(&mut encoded, value.len() as u64);
        encoded.extend_from_slice(value.as_bytes());
        self.value_index.insert(value.to_string(), index);
        self.values.push(encoded);
        index
    }

    fn key_index(&mut self, key: &'static str) -> u32 {
        if let Some(index) = self.keys.iter().position(|k| *k == key) {
            return index as u32;
        }
        self.keys.push(key);
        (self.keys.len() - 1) as u32
    }

    /// Appends one feature: `coordinates` in tile-extent units, `properties` as key/value pairs
    fn add_feature(&mut self, id: u64, point: bool, coordinates: &[[i32; 2]], properties: &[(&'static str, String)]) {
        // Geometry commands: MoveTo the first point, then LineTo the rest
        let mut geometry: Vec<u8> = Vec::new();
        let mut last = [0i32; 2];
        write_varint(&mut geometry, 1 | (1 << 3)); // MoveTo, one point
        let [x, y] = coordinates[0];
        write_varint(&mut geometry, zigzag(x - last[0]));
        write_varint(&mut geometry, zigzag(y - last[1]));
        last = coordinates[0];
        if !point && coordinates.len() > 1 {
            write_varint(&mut geometry, 2 | (((coordinates.len() - 1) as u64) << 3)); // LineTo
            for coordinate in &coordinates[1..] {
                let [x, y] = *coordinate;
                write_varint(&mut geometry, zigzag(x - last[0]));
                write_varint(&mut geometry, zigzag(y - last[1]));
                last = [x, y];
            }
        }

        // Tags: (key index, value index) pairs, packed
        let mut tags: Vec<u8> = Vec::new();
        for (key, value) in properties {
            write_varint(&mut tags, self.key_index(key) as u64);
            write_varint(&mut tags, self.value_index(value) as u64);
        }

        let mut feature: Vec<u8> = Vec::new();
        write_varint_field(&mut feature, 1, id);
        write_field(&mut feature, 2);
        write_varint(&mut feature, tags.len() as u64);
        feature.extend_from_slice(&tags);
        write_varint_field(&mut feature, 3, if point { 1 } else { 2 });
        write_field(&mut feature, 4);
        write_varint(&mut feature, geometry.len() as u64);
        feature.extend_from_slice(&geometry);

        write_field(&mut self.features, 2);
        write_varint(&mut self.features, feature.len() as u64);
        self.features.extend_from_slice(&feature);
    }

    /// Finishes the layer message (version, name, keys, values, extent) wrapped in the tile
    fn finish(self) -> Vec<u8> {
        let mut layer: Vec<u8> = Vec::new();
        write_varint_field(&mut layer, 15, 2); // version
        write_field(&mut layer, 1);
        write_varint(&mut layer, LAYER_NAME.len() as u64);
        layer.extend_from_slice(LAYER_NAME.as_bytes());
        layer.extend_from_slice(&self.features);
        for key in self.keys {
            write_field(&mut layer, 3);
            write_varint(&mut layer, key.len() as u64);
            layer.extend_from_slice(key.as_bytes());
        }
        for value in self.values {
            write_field(&mut layer, 4);
            write_varint(&mut layer, value.len() as u64);
            layer.extend_from_slice(&value);
        }
        write_varint_field(&mut layer, 5, EXTENT as u64);

        // The tile message holds the layer in field 3
        let mut tile: Vec<u8> = Vec::new();
        write_field(&mut tile, 3);
        write_varint(&mut tile, layer.len() as u64);
        tile.extend_from_slice(&layer);
        tile
    }
}

// ---------------------------------------------------------------------------------------------
// PMTiles archive writing (spec v3)
// ---------------------------------------------------------------------------------------------

struct DirectoryEntry {
    tile_id: u64,
    /// Offset relative to the section the entry points into (tiles or leaves)
    offset: u64,
    length: u64,
    /// Number of consecutive tile ids (starting at `tile_id`) sharing this content
    run_length: u32,
}

fn compress(data: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(data).expect("gzip write failed");
    encoder.finish().expect("gzip finish failed")
}

fn serialize_entries(entries: &[DirectoryEntry]) -> Vec<u8> {
    // The directory is column-strided (deserializeIndex of the reference implementation): the
    // entry count, then the tile ids as deltas from the previous one, then the run lengths, the
    // lengths, and finally the offsets — where 0 means "contiguous with the previous content"
    // and any other value is the offset plus one
    let mut buf: Vec<u8> = Vec::new();
    write_varint(&mut buf, entries.len() as u64);
    let mut last_id = 0u64;
    for entry in entries {
        write_varint(&mut buf, entry.tile_id - last_id);
        last_id = entry.tile_id;
    }
    for entry in entries {
        write_varint(&mut buf, u64::from(entry.run_length));
    }
    for entry in entries {
        write_varint(&mut buf, entry.length);
    }
    for (index, entry) in entries.iter().enumerate() {
        if index > 0 && entry.offset == entries[index - 1].offset + entries[index - 1].length {
            write_varint(&mut buf, 0);
        } else {
            write_varint(&mut buf, entry.offset + 1);
        }
    }
    buf
}

/// One archive being built: gzip-compressed MVT tiles keyed by their PMTiles tile id
pub struct PmtilesArchive {
    tiles: BTreeMap<u64, Vec<u8>>,
    metadata: String,
    bounds: [f64; 4],
}

impl PmtilesArchive {
    pub fn new(metadata: String) -> Self {
        Self { tiles: BTreeMap::new(), metadata, bounds: [180.0, 90.0, -180.0, -90.0] }
    }

    pub fn add_tile(&mut self, z: u8, x: u32, y: u32, mvt: Vec<u8>) {
        self.tiles.insert(zxy_to_tile_id(z, x, y), compress(&mvt));
    }

    pub fn extend_bounds(&mut self, lon: f64, lat: f64) {
        self.bounds[0] = self.bounds[0].min(lon);
        self.bounds[1] = self.bounds[1].min(lat);
        self.bounds[2] = self.bounds[2].max(lon);
        self.bounds[3] = self.bounds[3].max(lat);
    }

    /// Serializes the archive: header, gzip-compressed JSON metadata, directories and tiles.
    /// Identical tile contents are stored once and referenced by run-length entries.
    pub fn write(self, path: &Path) -> Result<usize, String> {
        // Deduplicate tile contents, then merge consecutive ids sharing one content into
        // run-length entries (only exact runs: every id in between maps to the same blob)
        let mut blob_offsets: std::collections::HashMap<Vec<u8>, usize> = std::collections::HashMap::new();
        let mut blobs: Vec<Vec<u8>> = Vec::new();
        let mut content_of_tile: Vec<usize> = Vec::with_capacity(self.tiles.len());
        for tile in self.tiles.values() {
            let index = match blob_offsets.get(tile) {
                Some(&index) => index,
                None => {
                    let index = blobs.len();
                    blob_offsets.insert(tile.clone(), index);
                    blobs.push(tile.clone());
                    index
                }
            };
            content_of_tile.push(index);
        }

        let mut entries: Vec<DirectoryEntry> = Vec::new();
        let mut tile_offset = 0usize;
        for (index, (&tile_id, tile)) in self.tiles.iter().enumerate() {
            let length = tile.len() as u64;
            match entries.last_mut() {
                Some(last)
                    if last.length == length
                        && last.offset + last.length == tile_offset as u64
                        && content_of_tile[index] == content_of_tile[index - last.run_length as usize] =>
                {
                    last.run_length += 1;
                }
                _ => entries.push(DirectoryEntry { tile_id, offset: tile_offset as u64, length, run_length: 1 }),
            }
            tile_offset += tile.len();
        }

        let tile_data: Vec<u8> = blobs.concat();
        let json = compress(self.metadata.as_bytes());

        // The entries serialize compressed under the root limit stay in the root; otherwise they
        // are chunked into leaf directories and the root points at the leaves
        let (root_entries, leaves): (Vec<u8>, Vec<u8>);
        if serialize_entries(&entries).len() <= ROOT_DIRECTORY_LIMIT {
            root_entries = compress(&serialize_entries(&entries));
            leaves = Vec::new();
        } else {
            // The root is a regular (column-strided) directory whose run_length 0 entries point
            // at the leaf directories
            let mut root: Vec<DirectoryEntry> = Vec::new();
            let mut leaf_blobs: Vec<u8> = Vec::new();
            for chunk in entries.chunks(LEAF_DIRECTORY_ENTRIES) {
                let compressed = compress(&serialize_entries(chunk));
                root.push(DirectoryEntry {
                    tile_id: chunk[0].tile_id,
                    offset: leaf_blobs.len() as u64,
                    length: compressed.len() as u64,
                    run_length: 0,
                });
                leaf_blobs.extend_from_slice(&compressed);
            }
            root_entries = compress(&serialize_entries(&root));
            leaves = leaf_blobs;
        }

        // The header is 127 bytes; the sections follow in order
        let header_len = 127usize;
        let mut offset = header_len;
        let root_offset = offset as u64;
        offset += root_entries.len();
        let json_offset = offset as u64;
        offset += json.len();
        let leaf_offset = offset as u64;
        offset += leaves.len();
        let tile_data_offset = offset as u64;

        let mut header: Vec<u8> = Vec::with_capacity(header_len);
        header.extend_from_slice(b"PMTiles");
        header.push(3); // spec version
        for value in [
            root_offset,
            root_entries.len() as u64,
            json_offset,
            json.len() as u64,
            leaf_offset,
            leaves.len() as u64,
            tile_data_offset,
            tile_data.len() as u64,
            self.tiles.len() as u64, // numAddressedTiles
            entries.len() as u64, // numTileEntries
            blobs.len() as u64,   // numTileContents
        ] {
            header.extend_from_slice(&value.to_le_bytes());
        }
        header.push(0); // clustered = false
        header.push(2); // internal compression = gzip
        header.push(2); // tile compression = gzip
        header.push(1); // tile type = MVT
        header.push(TILE_ZOOM);
        header.push(TILE_ZOOM);
        for degrees in self.bounds {
            header.extend_from_slice(&((degrees * 1e7).clamp(i32::MIN as f64, i32::MAX as f64) as i32).to_le_bytes());
        }
        header.push(13); // center zoom
        header.extend_from_slice(&(((self.bounds[0] + self.bounds[2]) / 2.0 * 1e7) as i32).to_le_bytes());
        header.extend_from_slice(&(((self.bounds[1] + self.bounds[3]) / 2.0 * 1e7) as i32).to_le_bytes());
        debug_assert_eq!(header.len(), header_len);

        let mut file = std::fs::File::create(path).map_err(|e| format!("could not create {}: {e}", path.display()))?;
        file.write_all(&header).map_err(|e| e.to_string())?;
        file.write_all(&root_entries).map_err(|e| e.to_string())?;
        file.write_all(&json).map_err(|e| e.to_string())?;
        file.write_all(&leaves).map_err(|e| e.to_string())?;
        file.write_all(&tile_data).map_err(|e| e.to_string())?;
        Ok(header_len + root_entries.len() + json.len() + leaves.len() + tile_data.len())
    }
}

// ---------------------------------------------------------------------------------------------
// Worldwide cliff archive (issue #616)
// ---------------------------------------------------------------------------------------------

/// Projects lon/lat into tile-extent units of the tile at z/x/y
fn project_to_tile(z: u8, x: u32, y: u32, lon: f64, lat: f64) -> [i32; 2] {
    let tiles = f64::from(1u32 << z);
    let tile_span_lon = 360.0 / tiles;
    let x0 = -180.0 + x as f64 * tile_span_lon;
    let north = tile_lat_north(z, y);
    let south = tile_lat_north(z, y + 1);
    let px = (lon - x0) / tile_span_lon * EXTENT as f64;
    let py = (north - lat) / (north - south) * EXTENT as f64;
    [px.round() as i32, py.round() as i32]
}

/// Clips a polyline against the axis-aligned rectangle `[x0, y0, x1, y1]` (Liang-Barsky per
/// segment), returning the parts that fall inside. Lines crossing tile borders are written into
/// both tiles, each with only its inside part.
fn clip_line(coordinates: &[[i32; 2]], rect: [i32; 4]) -> Vec<Vec<[i32; 2]>> {
    let mut parts: Vec<Vec<[i32; 2]>> = Vec::new();
    let mut current: Vec<[i32; 2]> = Vec::new();
    let inside = |p: [i32; 2]| p[0] >= rect[0] && p[0] <= rect[2] && p[1] >= rect[1] && p[1] <= rect[3];
    // Intersection of the segment a->b with the rectangle border, at a parameter t of the segment
    let intersect = |a: [i32; 2], b: [i32; 2]| -> [i32; 2] {
        let dx = (b[0] - a[0]) as f64;
        let dy = (b[1] - a[1]) as f64;
        let mut t = f64::INFINITY;
        if b[0] != a[0] {
            let tx = if b[0] > a[0] { (rect[2] - a[0]) as f64 / dx } else { (rect[0] - a[0]) as f64 / dx };
            t = t.min(tx.max(0.0));
        }
        if b[1] != a[1] {
            let ty = if b[1] > a[1] { (rect[3] - a[1]) as f64 / dy } else { (rect[1] - a[1]) as f64 / dy };
            t = t.min(ty.max(0.0));
        }
        let t = t.clamp(0.0, 1.0);
        [(a[0] as f64 + t * dx).round() as i32, (a[1] as f64 + t * dy).round() as i32]
    };
    for pair in coordinates.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let (in_a, in_b) = (inside(a), inside(b));
        if in_a {
            current.push(a);
        }
        if in_a != in_b {
            let boundary = intersect(a, b);
            if in_a {
                // Leaving the rectangle: close the current part
                current.push(boundary);
                parts.push(std::mem::take(&mut current));
            } else {
                // Entering the rectangle: start a part at the boundary
                parts.push(std::mem::take(&mut current));
                current.push(boundary);
            }
        }
    }
    let last = *coordinates.last().expect("line without coordinates");
    if inside(last) {
        current.push(last);
    }
    if current.len() > 1 {
        parts.push(current);
    }
    parts.retain(|part| part.len() > 1);
    parts
}

/// The part of one cliff drawn in one tile: the cliff's properties are encoded from the cliff
/// itself when the tile is written, so the long property strings are never held per tile.
struct TileFeature {
    cliff: usize,
    coordinates: Vec<[i32; 2]>,
}

fn encode_geometry(geometry: &[[f64; 2]]) -> String {
    geometry.iter().map(|[lon, lat]| format!("{lon:.6},{lat:.6}")).collect::<Vec<_>>().join(";")
}

/// The geometry and node ids of a cliff drawn as a line: ways with their whole geometry
fn line_of(cliff: &CliffPoint) -> Option<(&[[f64; 2]], &[i64])> {
    match (&cliff.geometry, &cliff.nodes) {
        (Some(geometry), Some(nodes)) if geometry.len() == nodes.len() && geometry.len() > 1 => Some((geometry, nodes)),
        _ => None,
    }
}

/// Builds the worldwide `cliffs.pmtiles` archive (issue #616). Line features carry the node ids
/// ("id,id,…") and the whole way geometry ("lon,lat;lon,lat;…") in their properties, so the map
/// builds editable working copies from the tiles alone (issue #473): the drawn line is the
/// tile-clipped one, the properties hold the whole way.
pub fn write_archive(target: &Path, cliffs: &[CliffPoint]) -> Result<usize, String> {
    let mut archive = PmtilesArchive::new(
        serde_json::json!({
            "name": "cliffs",
            "description": "Cliff lines and points of the world, editable on the map (issues #55, #616)",
            "version": 2,
            "vector_layers": [{
                "id": LAYER_NAME,
                "fields": { "ref": "String", "name": "String", "nodes": "String", "geom": "String" },
            }],
        })
        .to_string(),
    );

    // A point lands in its tile; a line is clipped into every tile its bbox touches
    let z = TILE_ZOOM;
    let tiles = 1u32 << z;
    let mut tile_features: BTreeMap<(u32, u32), Vec<TileFeature>> = BTreeMap::new();
    for (index, cliff) in cliffs.iter().enumerate() {
        if let Some((geometry, _)) = line_of(cliff) {
            let min_lon = geometry.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
            let max_lon = geometry.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
            let min_lat = geometry.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min);
            let max_lat = geometry.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max);
            archive.extend_bounds(min_lon, min_lat);
            archive.extend_bounds(max_lon, max_lat);
            let x0 = (lon_to_tile_x(z, min_lon).floor() as i64).max(0) as u32;
            let x1 = (lon_to_tile_x(z, max_lon).floor() as i64).min(tiles as i64 - 1) as u32;
            let y0 = (lat_to_tile_y(z, max_lat).floor() as i64).max(0) as u32;
            let y1 = (lat_to_tile_y(z, min_lat).floor() as i64).min(tiles as i64 - 1) as u32;
            let rect = [-TILE_BUFFER, -TILE_BUFFER, EXTENT + TILE_BUFFER, EXTENT + TILE_BUFFER];
            for x in x0..=x1 {
                for y in y0..=y1 {
                    let projected: Vec<[i32; 2]> = geometry.iter().map(|[lon, lat]| project_to_tile(z, x, y, *lon, *lat)).collect();
                    for part in clip_line(&projected, rect) {
                        tile_features.entry((x, y)).or_default().push(TileFeature { cliff: index, coordinates: part });
                    }
                }
            }
        } else {
            archive.extend_bounds(cliff.lon, cliff.lat);
            let x = lon_to_tile_x(z, cliff.lon).floor() as u32;
            let y = lat_to_tile_y(z, cliff.lat).floor() as u32;
            if x < tiles && y < tiles {
                let coordinates = vec![project_to_tile(z, x, y, cliff.lon, cliff.lat)];
                tile_features.entry((x, y)).or_default().push(TileFeature { cliff: index, coordinates });
            }
        }
    }

    for ((x, y), features) in tile_features {
        let mut tile = MvtTile::new();
        for feature in features {
            let cliff = &cliffs[feature.cliff];
            let Ok(id) = cliff.id[1..].parse::<u64>() else { continue };
            let mut properties = vec![(KEY_REF, cliff.id.clone()), (KEY_NAME, cliff.name.clone().unwrap_or_default())];
            let line = line_of(cliff);
            if let Some((geometry, nodes)) = line {
                properties.push((KEY_NODES, nodes.iter().map(|id| id.to_string()).collect::<Vec<_>>().join(",")));
                properties.push((KEY_GEOM, encode_geometry(geometry)));
            }
            tile.add_feature(id, line.is_none(), &feature.coordinates, &properties);
        }
        archive.add_tile(z, x, y, tile.finish());
    }
    archive.write(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reference tile ids computed with zxyToTileId of the `pmtiles` npm package
    #[test]
    fn tile_ids_match_the_reference_implementation() {
        for (z, x, y, expected) in [
            (0u8, 0u32, 0u32, 0u64),
            (4, 3, 5, 137),
            (10, 1, 2, 349_532),
            (12, 2047, 2047, 8_388_607),
            (12, 0, 4095, 11_184_810),
            (13, 4094, 4094, 33_554_429),
            (14, 8191, 0, 111_848_106),
            (14, 5000, 6000, 124_791_573),
        ] {
            assert_eq!(zxy_to_tile_id(z, x, y), expected, "tile id of {z}/{x}/{y}");
        }
    }

    #[test]
    fn tile_ids_of_a_zoom_are_contiguous() {
        // The ids of one zoom cover 4^z values starting at (4^z - 1) / 3, in Hilbert order
        let base = (4u64.pow(2) - 1) / 3;
        assert_eq!(zxy_to_tile_id(2, 0, 0), base);
        assert_eq!(zxy_to_tile_id(6, 63, 63), 4095);
        // Every id of the zoom is unique
        let mut ids: Vec<u64> = (0..64u32)
            .flat_map(|x| (0..64u32).map(move |y| zxy_to_tile_id(6, x, y)))
            .collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), 64 * 64);
    }

    #[test]
    fn tile_lat_edges_match_the_mercator_grid() {
        // At zoom 1 the equator is the border between the rows: row 0 starts at the equator
        assert!(tile_lat_north(1, 1).abs() < 1e-9);
        assert!((tile_lat_north(1, 0) - 85.051_128).abs() < 1e-4);
        // Row 0 of any zoom spans down from ~85.05 N
        assert!((tile_lat_north(0, 0) - 85.051_128).abs() < 1e-4);
    }

    #[test]
    fn varints_roundtrip() {
        for value in [0u64, 1, 127, 128, 300, 16384, u32::MAX as u64, u64::MAX] {
            let mut buf = Vec::new();
            write_varint(&mut buf, value);
            let mut decoded = 0u64;
            let mut shift = 0;
            for byte in &buf {
                decoded |= u64::from(byte & 0x7f) << shift;
                shift += 7;
            }
            assert_eq!(decoded, value);
        }
    }

    #[test]
    fn archive_contains_the_cliff_features() {
        // One cliff way of three points and one cliff point, close enough to share tiles
        let cliffs = vec![
            CliffPoint {
                id: "w123".into(),
                lon: -4.74,
                lat: 36.91,
                name: Some("Test cliff".into()),
                geometry: Some(vec![[-4.7405, 36.9105], [-4.74, 36.911], [-4.7395, 36.9115]]),
                nodes: Some(vec![1, 2, 3]),
            },
            CliffPoint {
                id: "n456".into(),
                lon: -4.7402,
                lat: 36.9108,
                name: None,
                geometry: None,
                nodes: None,
            },
        ];
        let out = std::env::temp_dir().join("bloknote-vectile-test");
        std::fs::create_dir_all(&out).unwrap();
        let size = write_archive(&out.join("cliffs.pmtiles"), &cliffs).expect("archive");
        let bytes = std::fs::read(out.join("cliffs.pmtiles")).expect("archive file");
        assert!(size > 200, "archive suspiciously small: {size}");
        assert_eq!(size, bytes.len());
        // The header counts: addressed tiles > 0, entries = 2 (the two features may share a tile)
        let read_u64 = |offset: usize| {
            u64::from_le_bytes(bytes[offset..offset + 8].try_into().unwrap())
        };
        let addressed = read_u64(72);
        assert!(addressed >= 1, "no tiles written (addressed={addressed})");
        let entries = read_u64(80);
        assert!(entries >= 1);
    }

    /// Reads a column-strided directory back (deserializeIndex of the reference implementation)
    fn deserialize_entries(gzipped: &[u8]) -> Vec<(u64, u64, u64, u64)> {
        use std::io::Read;
        let mut bytes = Vec::new();
        flate2::read::GzDecoder::new(gzipped).read_to_end(&mut bytes).unwrap();
        let mut position = 0usize;
        let mut varint = || {
            let (mut value, mut shift) = (0u64, 0);
            loop {
                let byte = bytes[position];
                position += 1;
                value |= u64::from(byte & 0x7f) << shift;
                shift += 7;
                if byte & 0x80 == 0 {
                    return value;
                }
            }
        };
        let count = varint() as usize;
        let mut ids = Vec::with_capacity(count);
        let mut last = 0u64;
        for _ in 0..count {
            last += varint();
            ids.push(last);
        }
        let runs: Vec<u64> = (0..count).map(|_| varint()).collect();
        let lengths: Vec<u64> = (0..count).map(|_| varint()).collect();
        let mut offsets: Vec<u64> = Vec::with_capacity(count);
        for i in 0..count {
            let raw = varint();
            offsets.push(if raw == 0 { offsets[i - 1] + lengths[i - 1] } else { raw - 1 });
        }
        (0..count).map(|i| (ids[i], runs[i], lengths[i], offsets[i])).collect()
    }

    #[test]
    fn large_archives_point_the_root_at_leaf_directories() {
        // Points far enough apart to land in distinct z14 tiles: the root directory overflows
        let cliffs: Vec<CliffPoint> = (0..6000)
            .map(|i| CliffPoint {
                id: format!("n{}", i + 1),
                lon: -170.0 + f64::from(i % 100) * 0.05,
                lat: 10.0 + f64::from(i / 100) * 0.05,
                name: None,
                geometry: None,
                nodes: None,
            })
            .collect();
        let path = std::env::temp_dir().join(format!("bloknote-vectile-leaves-{}.pmtiles", std::process::id()));
        write_archive(&path, &cliffs).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        let read_u64 = |offset: usize| u64::from_le_bytes(bytes[offset..offset + 8].try_into().unwrap()) as usize;
        let (root_offset, root_length, leaf_offset) = (read_u64(8), read_u64(16), read_u64(40));
        assert_eq!(read_u64(72), 6000, "numAddressedTiles");
        let root = deserialize_entries(&bytes[root_offset..root_offset + root_length]);
        assert!(root.len() > 1 && root.iter().all(|&(_, run, _, _)| run == 0), "the root must only point at leaves");
        let mut tiles = 0;
        for &(first_id, _, length, offset) in &root {
            let start = leaf_offset + offset as usize;
            let leaf = deserialize_entries(&bytes[start..start + length as usize]);
            assert_eq!(leaf[0].0, first_id);
            tiles += leaf.len();
        }
        assert_eq!(tiles, 6000);
        std::fs::remove_file(&path).unwrap();
    }
}
