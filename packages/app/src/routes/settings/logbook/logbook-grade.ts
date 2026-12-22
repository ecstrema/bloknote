import { convertGrade, getScale } from "@bloknote/holy-grade";
import { styleFromGradeScale } from "@bloknote/osm-climbing";
import { gradingScales } from "#lib/data/grading-scales.svelte.js";
import type { Grade } from "#lib/types.js";

export function displayLogbookGrade(grade: Grade): Grade {
  if (grade.scale === "unknown") return grade;
  const scale = getScale(grade.scale);
  if (!scale || (scale.gradeType !== "route" && scale.gradeType !== "boulder" && scale.gradeType !== "viaFerrata")) {
    return grade;
  }
  const targetId = gradingScales.effective(scale.gradeType);
  if (targetId === grade.scale) return grade;
  const target = getScale(targetId);
  const converted = target ? convertGrade(grade.v, scale, target) : undefined;
  return converted && target ? { v: converted, scale: target.id } : grade;
}

/**
 * The style of a log whose route is not on the map (issue #779): the grade scale determines the
 * style when it can (Fontainebleau → boulder, WI → ice, ...). Route-family scales (French, YDS,
 * ...) cannot tell sport from trad, so they assume sport for now.
 */
export function inferredLogStyle(scale: Grade["scale"]): string {
  return (
    styleFromGradeScale(scale) ??
    (scale !== "unknown" && getScale(scale)?.gradeType === "route" ? "sport" : "unknown")
  );
}
