import { haversineMeters } from "@bloknote/common";
import type { OsmFeature } from "osm-api";

export interface PulseStats {
  /** Items with a known edit timestamp */
  total: number;
  /** Items without a usable timestamp (e.g. created locally, not yet uploaded) */
  untimed: number;
  /** Age in ms of the most recent edit */
  lastEditAgeMs: number | undefined;
  /** Age in ms of the oldest edit */
  oldestEditAgeMs: number | undefined;
  /** Median edit age in ms */
  medianAgeMs: number | undefined;
}

export function computePulseStats(features: OsmFeature[], now: number = Date.now()): PulseStats {
  const ages: number[] = [];
  let untimed = 0;

  for (const feature of features) {
    const ts = feature.timestamp ? Date.parse(feature.timestamp) : NaN;
    if (!Number.isFinite(ts)) {
      untimed++;
      continue;
    }
    ages.push(now - ts);
  }
  ages.sort((a, b) => a - b);

  return {
    total: ages.length,
    untimed,
    lastEditAgeMs: ages.at(0),
    oldestEditAgeMs: ages.at(-1),
    medianAgeMs: ages.at(Math.floor(ages.length / 2)),
  };
}

export interface EditAgeBin {
  key: string;
  label: string;
  count: number;
}

export function editAgeHistogram(features: OsmFeature[], now: number = Date.now()): EditAgeBin[] {
  const day = 86_400_000;
  const bins = [
    { key: "day", label: "<1 day", max: day },
    { key: "week", label: "<1 week", max: 7 * day },
    { key: "month", label: "<1 month", max: 30 * day },
    { key: "quarter", label: "<3 months", max: 90 * day },
    { key: "year", label: "<1 year", max: 365 * day },
    { key: "older", label: "1+ year", max: Infinity },
  ];
  const counts = bins.map((bin) => ({ ...bin, count: 0 }));
  for (const feature of features) {
    const timestamp = feature.timestamp ? Date.parse(feature.timestamp) : NaN;
    if (!Number.isFinite(timestamp)) continue;
    const age = Math.max(0, now - timestamp);
    counts.find((bin) => age < bin.max)!.count++;
  }
  return counts.map(({ key, label, count }) => ({ key, label, count }));
}

export interface ItemTagChange {
  key: string;
  /** Previous value, `undefined` when the tag was added */
  from: string | undefined;
  /** New value, `undefined` when the tag was removed */
  to: string | undefined;
}

export interface ItemVersion {
  version: number;
  timestamp: number | undefined;
  user: string | undefined;
  changeset: number | undefined;
  /** False when this version deleted the element */
  visible: boolean;
  /** Tag changes relative to the previous version; empty for the first version */
  tagChanges: ItemTagChange[];
  /** Human-readable geometry change relative to the previous version (issue #218) */
  geometryChange: string | undefined;
}

export function formatDistance(meters: number): string {
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

/**
 * Resolved member-node histories of a way, used to detect geometry changes that only show
 * up on the member nodes themselves (issue #220): the way keeps the same node ids while a
 * node was moved in its own history.
 */
export type NodeHistoryIndex = Map<number, OsmFeature[]>;

/** Resolves the position of a node as of a given time: the newest version created at or before `at` */
function nodePositionAt(history: OsmFeature[] | undefined, at: number): { lat: number; lon: number } | undefined {
  if (!history || history.length === 0) return undefined;
  // One pass instead of a copy+sort per call: the highest version at or before `at` wins, and the
  // oldest version is the fallback when every version is newer (previous behaviour)
  let best: OsmFeature | undefined;
  let bestVersion = -Infinity;
  let oldest: OsmFeature | undefined;
  let oldestVersion = Infinity;
  for (const version of history) {
    if (version.version < oldestVersion) {
      oldestVersion = version.version;
      oldest = version;
    }
    const ts = Date.parse(version.timestamp);
    if (!Number.isFinite(ts) || ts > at) continue;
    if (version.version > bestVersion) {
      bestVersion = version.version;
      best = version;
    }
  }
  const resolved = best ?? oldest;
  return resolved?.type === "node" && resolved.lat !== undefined && resolved.lon !== undefined ? resolved : undefined;
}

/** Geometry change description between two versions, `undefined` when unchanged */
function geometryChange(
  previous: OsmFeature,
  feature: OsmFeature,
  nodeHistories?: NodeHistoryIndex,
): string | undefined {
  if (feature.type === "node" && previous.type === "node") {
    const moved = haversineMeters(previous, feature);
    return moved >= 0.1 ? `moved ${formatDistance(moved)}` : undefined;
  }
  if (feature.type === "way" && previous.type === "way") {
    if (JSON.stringify(previous.nodes) !== JSON.stringify(feature.nodes)) return "node list changed";
    // The node list is unchanged: detect member-node moves through their resolved positions
    // (issue #220). Positions may be unavailable (histories not fetched or too many nodes).
    if (!nodeHistories) return undefined;
    const at = Date.parse(feature.timestamp);
    const before = Date.parse(previous.timestamp);
    let total = 0;
    let movedCount = 0;
    const movedIds: number[] = [];
    for (const nodeId of feature.nodes ?? []) {
      const a = nodePositionAt(nodeHistories.get(nodeId), before);
      const b = nodePositionAt(nodeHistories.get(nodeId), at);
      if (!a || !b) continue;
      const moved = haversineMeters(a, b);
      if (moved < 0.1) continue;
      total += moved;
      movedCount++;
      movedIds.push(nodeId);
    }
    if (movedCount === 0) return undefined;
    const ids = movedIds.slice(0, 5).join(", ");
    return `nodes moved ${formatDistance(total)} (${movedCount} node${movedCount === 1 ? "" : "s"}: ${ids}${movedIds.length > 5 ? ",…" : ""})`;
  }
  if (feature.type === "relation" && previous.type === "relation") {
    return JSON.stringify(previous.members) === JSON.stringify(feature.members) ? undefined : "member list changed";
  }
  return undefined;
}

/**
 * Turns an OSM feature history (all versions of one element, as returned by the OSM API
 * `/history` endpoint) into a newest-first version timeline with the tags that changed at each
 * version (issue #217).
 */
export function historyVersions(history: OsmFeature[], nodeHistories?: NodeHistoryIndex): ItemVersion[] {
  const sorted = [...history].sort((a, b) => a.version - b.version);
  const versions: ItemVersion[] = [];
  let previous: OsmFeature | undefined;
  for (const feature of sorted) {
    const tagChanges: ItemTagChange[] = [];
    if (previous) {
      const keys = new Set([...Object.keys(previous.tags ?? {}), ...Object.keys(feature.tags ?? {})]);
      for (const key of keys) {
        const from = previous.tags?.[key];
        const to = feature.tags?.[key];
        if (from !== to) tagChanges.push({ key, from, to });
      }
      tagChanges.sort((a, b) => a.key.localeCompare(b.key));
    }
    const ts = Date.parse(feature.timestamp);
    versions.unshift({
      version: feature.version,
      timestamp: Number.isFinite(ts) ? ts : undefined,
      user: feature.user,
      changeset: feature.changeset,
      visible: feature.visible !== false,
      tagChanges,
      geometryChange: previous ? geometryChange(previous, feature, nodeHistories) : undefined,
    });
    previous = feature;
  }
  return versions;
}

function unit(value: number, singular: string, plural: string): string {
  return `${value} ${value === 1 ? singular : plural}`;
}

/** Human-readable relative age, e.g. "3 days ago", "just now" */
export function formatAge(ageMs: number): string {
  if (ageMs < 0) return "in the future";
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${unit(minutes, "minute", "minutes")} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${unit(hours, "hour", "hours")} ago`;
  const days = Math.floor(hours / 24);
  if (days <= 60) return `${unit(days, "day", "days")} ago`;
  const months = Math.floor(days / 30.44);
  if (months < 24) return `${unit(months, "month", "months")} ago`;
  return `${unit(Math.floor(days / 365.25), "year", "years")} ago`;
}
