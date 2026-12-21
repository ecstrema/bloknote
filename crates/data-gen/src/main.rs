//! Entry point of the data generation pipeline (main.ts, issue #418): bootstraps the raw climbing
//! and cliffs caches from Overpass when they are missing, keeps them current with the OSM
//! replication diffs (hourly or daily .osc files), and generates the static world API.
//!
//! Usage:
//!   data-gen                      apply the OSM diffs, then generate the static API
//!   data-gen --download-only      update the raw caches only: the caller persists them right
//!                                 after this step, so a later build failure costs no downloads
//!   data-gen --no-update          generate the static API from the caches as they are
//!   data-gen --redownload         force a full Overpass bootstrap of climbing + cliffs data
//!   data-gen --redownload-cliffs  force a full Overpass bootstrap of the cliffs data only
//!   data-gen --redownload-climbing
//!
//! The diffs must be able to recompute the latest state. When a cache drifts away (invalid or
//! beyond the replication window), the run fails and asks for an explicit `--redownload` instead
//! of silently going through the new data again.

mod cliffs;
mod download;
mod geo;
mod osc;
mod replication;
mod rss;
mod static_api;
#[cfg(test)]
mod tests;
mod types;
mod util;
mod vectile;
mod world_points;

use std::path::{Path, PathBuf};

use crate::replication::DiffUpdateOptions;

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().expect("failed to resolve the repository root")
}

/// Loads packages/app/.env.local so that the overpass.ch API key is configured in a single place
/// (issue #285). Real environment variables take precedence over the file.
fn load_env_local(path: &Path) {
    let Ok(content) = std::fs::read_to_string(path) else { return };
    for line in content.lines() {
        let Some((key, value)) = line.split_once('=') else { continue };
        if key.is_empty() || !key.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_') {
            continue;
        }
        if std::env::var_os(key).is_none() {
            let value = value.trim().trim_matches('"').trim_matches('\'');
            std::env::set_var(key, value);
        }
    }
}

fn fail(message: &str) -> ! {
    eprintln!("error: {message}");
    std::process::exit(1)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("flags: --redownload | --redownload-climbing | --redownload-cliffs | --download-only | --no-update");
        return;
    }
    let redownload = args.iter().any(|a| a == "--redownload");
    let redownload_climbing = redownload || args.iter().any(|a| a == "--redownload-climbing");
    let redownload_cliffs = redownload || args.iter().any(|a| a == "--redownload-cliffs");
    let download_only = args.iter().any(|a| a == "--download-only");
    let no_update = args.iter().any(|a| a == "--no-update");

    let root = repo_root();
    load_env_local(&root.join("packages/app/.env.local"));

    let cache_directory = root.join("packages/climbing-data/src");
    let climbing_cache = cache_directory.join("climbing.json");
    let cliffs_cache = cache_directory.join("cliffs.json");
    let rss_previous_versions_cache = cache_directory.join("rss-previous-versions.json");
    let out_api_directory = root.join("packages/climbing-data/build");
    let geo_index_file = root.join("packages/reverse-geocoding-data/output/hierarchy-index.json");
    let reverse_geocoding_data_directory = root.join("packages/reverse-geocoding-data/data");

    // Climbing data: bootstrap from Overpass when missing, then only apply the OSM diffs. This is
    // the whole network access of the build: the caller persists the raw caches right after it, so
    // a failure of any later step (merge, scan, tests, site build) never costs the expensive
    // Overpass downloads (issues #55, #527).
    // A climbing cache from before issue #712 holds the via ferrata ways without their geometry,
    // and the diffs only re-fetch the changed ones: bootstrap it again, once
    let before_712 = std::fs::read(&climbing_cache).is_ok_and(|bytes| !bytes.windows(11).any(|w| w == b"\"geometry\":"));
    if !no_update {
        ensure_fresh_cache(
            &climbing_cache,
            &world_points::world_climbing_query(),
            redownload_climbing || before_712,
            no_update,
            "climbing data",
            &DiffUpdateOptions {
                selector: &world_points::matches_world_climbing_query,
                filter_key: "climbing",
                out: world_points::WORLD_CLIMBING_OUTPUT,
                subject: "climbing data",
            },
        )
        .unwrap_or_else(|error| fail(&format!("{error}\nRun `data-gen --redownload` to bootstrap the cache from Overpass.")));

        // Cliffs are auxiliary data (issue #55): a failed download must not break the build, the
        // generation proceeds without them
        if let Err(error) = cliffs::update_cliffs_cache(&cliffs_cache, redownload_cliffs) {
            println!("warning: Skipping the cliffs update (issue #55): {error}");
        }
    }
    if download_only {
        println!("--download-only: raw OSM caches updated, skipping the static API generation");
        return;
    }

    // Keep the current API available if downloading the source data fails: the output directory is
    // only replaced once the source caches are ready.
    if out_api_directory.exists() {
        println!("Deleting existing output directory at {}", out_api_directory.display());
        std::fs::remove_dir_all(&out_api_directory).expect("failed to delete the output directory");
    }

    let options = static_api::StaticApiOptions {
        out_api_directory: &out_api_directory,
        geo_index_file: &geo_index_file,
        reverse_geocoding_data_directory: &reverse_geocoding_data_directory,
        rss_previous_versions_cache: &rss_previous_versions_cache,
    };
    let elements = static_api::read_osm_data(&[climbing_cache]);

    // Cliffs are auxiliary data (issue #55): a failed scan must not break the climbing API. The
    // cliffs cache carries the whole geometry of every cliff way, which the climbing cache (`out
    // center`) lacks: the static API injects the real path of the tree cliff ways from it (issue
    // #441). It is read in one streaming pass, then tiled into the worldwide archive (issue #616).
    let cliff_scan = cliffs::scan_cliffs(&cliffs_cache)
        .inspect_err(|error| println!("warning: Skipping the cliffs (issue #55): {error}"))
        .ok();
    static_api::write_static_api(&options, &elements, cliff_scan.as_ref().map(|scan| &scan.geometries).unwrap_or(&Default::default()));

    if let Some(scan) = cliff_scan {
        match vectile::write_archive(&out_api_directory.join("world/cliffs.pmtiles"), &scan.cliffs) {
            Ok(size) => println!("cliffs: {} cliffs tiled into world/cliffs.pmtiles ({:.1} MB)", scan.cliffs.len(), size as f64 / 1e6),
            Err(error) => println!("warning: Skipping the cliff tiles (issue #55): {error}"),
        }
    }
}

/// Keeps a raw Overpass cache current: applies the OSM replication diffs on top of it, falling
/// back to a full Overpass bootstrap only when the cache is missing. A stale cache (beyond the
/// replication window) or a cache the diffs cannot fix is a hard error: the diffs must be able to
/// recompute the latest state, and drift is fixed with an explicit `--redownload`.
fn ensure_fresh_cache(
    cache_path: &Path,
    bootstrap_query: &str,
    force: bool,
    no_update: bool,
    subject: &str,
    options: &DiffUpdateOptions,
) -> Result<(), String> {
    if force || !cache_path.exists() {
        println!("Bootstrapping {subject} from Overpass...");
        // The download is filtered with the diff selector (issue #421): the query selects a wide
        // superset of the cache, and the predicate narrows it locally
        return download::download_overpass_data(bootstrap_query, cache_path, force, subject, true, Some(options.selector));
    }
    if no_update {
        return Ok(());
    }
    // Transient network failures are retried; permanent ones ask for a manual redownload
    let attempts = 3;
    for attempt in 1..=attempts {
        match replication::update_cache_with_diffs(cache_path, options) {
            Ok(()) => return Ok(()),
            Err(error) => {
                if error.downcast_ref::<replication::PermanentDiffError>().is_some() || attempt == attempts {
                    return Err(error.to_string());
                }
                println!(
                    "warning: {subject}: incremental OSM update failed ({error}), retrying in 30 s ({} tries left)",
                    attempts - attempt
                );
                std::thread::sleep(std::time::Duration::from_secs(30));
            }
        }
    }
    Ok(())
}
