import type { DataJSON } from "@bloknote/climbing-data-gen";
import { computeClimbStats, mergeSectorStats, type SectorStats } from "@bloknote/osm-climbing";
import type { OsmFeature } from "osm-api";

export interface SubtreeStatsRow {
  slug: string;
  data: string;
}

export function aggregateSubtreeStats(rows: SubtreeStatsRow[], rootSlug: string) {
  const prefix = rootSlug ? `${rootSlug}/` : "";
  const summaries: SectorStats[] = [];
  const childSummaries = new Map<string, SectorStats[]>();

  for (const row of rows) {
    const feature = JSON.parse(row.data) as DataJSON;
    if (feature.type === "geographic") continue;
    const summary = computeClimbStats(feature as OsmFeature);
    summaries.push(summary);

    if (row.slug === rootSlug) continue;
    const child = row.slug.slice(prefix.length).split("/")[0];
    if (!child) continue;
    const childSlug = `${prefix}${child}`;
    childSummaries.get(childSlug)?.push(summary) ?? childSummaries.set(childSlug, [summary]);
  }

  return {
    stats: mergeSectorStats(summaries),
    children: Object.fromEntries(
      [...childSummaries].map(([slug, child]) => [slug, mergeSectorStats(child)]),
    ),
  };
}
