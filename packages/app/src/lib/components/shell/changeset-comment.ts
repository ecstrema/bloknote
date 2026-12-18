import type { OsmFeature } from "osm-api";
import { getNameOSM } from "@bloknote/osm-climbing";

import { commonParentSlug } from "#lib/data/app-state.js";
import type { FeatureDiff } from "#lib/data/network/osm.svelte.js";

/** OSM caps the changeset comment at 255 characters */
const MAX_LENGTH = 255;

/** Slugs of the features living outside of the data tree: they carry no region (issue #473) */
const NON_REGIONAL_SLUG = /^(cliff|rock|way-node)\//;

type Feature = { initial?: OsmFeature; final?: OsmFeature };

/**
 * Builds the changeset comment from the picked changes alone (issue #666): a deterministic
 * template instead of a model — offline, free, no diff sent anywhere, and always accurate to
 * what the diff below shows. Changeset comments are read by mappers of every language, so the
 * wording stays English like the rest of the changeset metadata (created_by, hashtags).
 *
 * `detailed` maps the slugs of the picked changes to their diff ("created" | "deleted" | field
 * diffs, as returned by `getDetailedChanges`), `features` maps the same slugs to their
 * before/after features (for the display names).
 */
export function describeChangeset(detailed: Map<string, FeatureDiff>, features: Map<string, Feature>): string {
  if (detailed.size === 0) return "";

  const nameOf = (slug: string): string => {
    const { initial, final } = features.get(slug) ?? {};
    return getNameOSM(final?.tags ?? initial?.tags ?? {}) ?? prettifySlug(slug);
  };

  if (detailed.size === 1) {
    const [slug, diff] = [...detailed.entries()][0]!;
    const type = features.get(slug)?.final?.type ?? features.get(slug)?.initial?.type ?? "feature";
    const name = nameOf(slug);
    if (diff === "created") return `Create ${type} "${name}"`.slice(0, MAX_LENGTH);
    if (diff === "deleted") return `Delete ${type} "${name}"`.slice(0, MAX_LENGTH);
    const aspects = modifiedAspects(diff);
    return `Update ${type} "${name}"${aspects.length > 0 ? `: ${aspects.join(", ")}` : ""}`.slice(0, MAX_LENGTH);
  }

  const counts = { created: 0, unnamed: 0, graded: 0, deleted: 0, renamed: 0, moved: 0, retagged: 0, members: 0 };
  for (const [slug, diff] of detailed) {
    if (diff === "created") {
      counts.created++;
      const tags = features.get(slug)?.final?.tags ?? {};
      if (!getNameOSM(tags)) counts.unnamed++;
      if (Object.keys(tags).some((key) => key.startsWith("climbing:grade:"))) counts.graded++;
    } else if (diff === "deleted") {
      counts.deleted++;
    } else {
      const aspects = modifiedAspects(diff);
      if (aspects.includes("renamed")) counts.renamed++;
      if (aspects.includes("moved")) counts.moved++;
      if (aspects.includes("edited tags")) counts.retagged++;
      if (aspects.includes("edited members")) counts.members++;
    }
  }

  const parts: string[] = [];
  if (counts.created > 0) {
    // Mappers reviewing the changeset care about the quality of the new data: how many of the
    // creations still lack a name, and how many carry a grade
    const sub = [
      counts.unnamed > 0 ? `${counts.unnamed} unnamed` : undefined,
      counts.graded > 0 ? `${counts.graded} graded` : undefined,
    ].filter((part) => part !== undefined);
    parts.push(`created ${counts.created}${sub.length > 0 ? ` (${sub.join(", ")})` : ""}`);
  }
  if (counts.renamed > 0) parts.push(`renamed ${counts.renamed}`);
  if (counts.moved > 0) parts.push(`moved ${counts.moved}`);
  if (counts.retagged > 0) parts.push(`edited tags on ${counts.retagged}`);
  if (counts.members > 0) parts.push(`edited members on ${counts.members}`);
  if (counts.deleted > 0) parts.push(`deleted ${counts.deleted}`);

  // The smallest place shared by every regional change names the area (issue #666); the cliff and
  // way-node changes carry no region and are left out of it
  const regional = [...detailed.keys()].filter((slug) => !NON_REGIONAL_SLUG.test(slug));
  const place = prettifySlug(commonParentSlug(regional) ?? "");
  const comment = `Climbing data${place ? ` in ${place}` : ""}: ${parts.join(", ")}`;
  return comment.slice(0, MAX_LENGTH);
}

/** The aspects of a modified feature worth mentioning, in changeset-review order */
function modifiedAspects(diff: Exclude<FeatureDiff, string>): string[] {
  const aspects: string[] = [];
  const tags = diff.get("tags");
  if (tags) {
    const entries = Object.entries(tags);
    if (entries.some(([key, change]) => key === "name" && change?.initial !== undefined && change?.final !== undefined)) {
      aspects.push("renamed");
    }
    if (entries.some(([key, change]) => key !== "name" && change !== undefined)) aspects.push("edited tags");
  }
  if (diff.get("lat")?.initial !== undefined || diff.get("lon")?.initial !== undefined || diff.get("nodes")) {
    aspects.push("moved");
  }
  if (diff.get("members")) aspects.push("edited members");
  if (diff.get("type")) aspects.push("changed type");
  return aspects;
}

/** "europe/france/fontainebleau" → "Fontainebleau": the comment names places like the slugs do */
function prettifySlug(slug: string): string {
  const text = (slug.split("/").at(-1) ?? "").replaceAll("-", " ");
  return text ? text[0]!.toUpperCase() + text.slice(1) : "";
}
