import { type ScaleId } from "@bloknote/holy-grade";
import { type StatGradeType } from "@bloknote/osm-climbing";
import { getDefaultGradingScales } from "#lib/data/parse/region-grading.js";
import { gradingScales } from "#lib/data/grading-scales.svelte.js";

const disciplineLabels = $derived({
  route: "Routes",
  boulder: "Boulders",
  ice: "Ice, mixed & dry tooling",
  aid: "Aid",
  viaFerrata: "Via ferrata",
  // No OSM grade tag maps to an alpinism scale, so no alpinism discipline is ever computed
  alpinism: "Alpinism",
});

/** Label of a stats discipline, as shown above its histogram */
export function disciplineLabel(type: StatGradeType): string {
  return disciplineLabels[type];
}

/** The scale a discipline's histogram is rendered in: the region default when the user knows it,
 * their effective scale otherwise */
export function disciplineScale(type: StatGradeType, slug: string): ScaleId {
  const defaults = getDefaultGradingScales(slug);
  if (type === "route" || type === "boulder") {
    const regionDefault = defaults[type];
    return gradingScales.isKnown(regionDefault) ? regionDefault : (gradingScales.effective(type) as ScaleId);
  }
  if (type === "ice") return "WI";
  if (type === "aid") return "Aid";
  return gradingScales.effective("viaFerrata") as ScaleId;
}
