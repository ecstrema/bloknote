import { getScale, getReference, type ScaleId, DIFFICULTY_RANGE } from "@bloknote/holy-grade";
import { scaleLinear } from "d3-scale";

// Scale from 0 to 120 (degrees). 50 is 0, 90 is 120. This is a linear scale, but we could use a log scale if we wanted to emphasize the lower grades more.
const scalor = scaleLinear([120, -80]).clamp(true);

export function getColorFromReference(reference: number, scaleId: ScaleId, dark = false): string {
  const scale = getScale(scaleId);
  if (!scale) {
    console.warn(`Scale ${scaleId} not found`);
    return dark ? "hsl(0deg 0% 65%)" : "hsl(0deg 0% 70%)";
  }
  const difficultyRange = DIFFICULTY_RANGE[scale.gradeType];
  const score = scalor.domain([difficultyRange.beginner, difficultyRange.pro])(reference);
  // Dark theme has the opposite contrast problem of the light one: dark red on black is hard to
  // read (issue #164), so lightness increases with difficulty instead of staying constant.
  const lightness = dark ? 62 + (score / 120) * 18 : 70;
  return `hsl(${score.toFixed(0)}deg 80% ${lightness.toFixed(0)}%)`;
}

export function getColorFromGrade(grade: string, scaleId: ScaleId, dark = false): string {
  const scale = getScale(scaleId);
  if (!scale) return getColorFromReference(0, scaleId, dark);
  return getColorFromReference(getReference(grade, scale) ?? 0, scaleId, dark);
}

/** Fixed color per coarse difficulty level (issue #762 followup): the levels aggregate the climbs
 * of every grading system on their own checkpoints (difficultyLevel), so one shared palette colors
 * them all — green for easy, through yellow and orange, to red for the hardest climbs. The hues
 * follow the same easy→hard gradient as getColorFromReference. */
const LEVEL_HUES = [120, 70, 30, -20, -60];

export function getColorFromLevel(level: number, dark = false): string {
  const hue = LEVEL_HUES[level] ?? LEVEL_HUES.at(-1)!;
  const lightness = dark ? 62 + ((hue + 80) / 200) * 18 : 70;
  return `hsl(${hue.toFixed(0)}deg 80% ${lightness.toFixed(0)}%)`;
}
