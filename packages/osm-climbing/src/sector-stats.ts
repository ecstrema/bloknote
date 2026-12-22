import type { GradeType, ScaleId } from "@bloknote/holy-grade";
import { DIFFICULTY_RANGE, getReference, getScale } from "@bloknote/holy-grade";
import type { OsmFeature } from "osm-api";
import { featureToTypeOSM, getGrade, gradeTags } from "./osm-tags.js";
import { extractRouteStyle, isTradRoute, ROUTE_STYLE_COLORS, ROUTE_STYLE_LABELS } from "./route-styles.js";

export type StatStyleKey =
  | "sport"
  | "viaferrata"
  | "trad"
  | "mixed"
  | "unknown"
  | "boulder"
  | "ice"
  | "aid"
  | "dry"
  | "toprope"
  | "deepwater";

export const STAT_STYLE_LABELS: Record<StatStyleKey, string> = {
  sport: ROUTE_STYLE_LABELS.sport!,
  viaferrata: ROUTE_STYLE_LABELS.viaferrata!,
  trad: "Trad",
  mixed: ROUTE_STYLE_LABELS.mixed!,
  unknown: "Unknown style",
  boulder: ROUTE_STYLE_LABELS.boulder!,
  ice: ROUTE_STYLE_LABELS.ice!,
  aid: ROUTE_STYLE_LABELS.aid!,
  dry: ROUTE_STYLE_LABELS.dry!,
  toprope: ROUTE_STYLE_LABELS.toprope!,
  deepwater: ROUTE_STYLE_LABELS.deepwater!,
};

export const STAT_STYLE_COLORS: Record<StatStyleKey, string> = {
  sport: ROUTE_STYLE_COLORS.sport!,
  viaferrata: ROUTE_STYLE_COLORS.viaferrata!,
  trad: ROUTE_STYLE_COLORS.trad!,
  mixed: ROUTE_STYLE_COLORS.mixed!,
  unknown: ROUTE_STYLE_COLORS.other!,
  boulder: ROUTE_STYLE_COLORS.boulder!,
  ice: ROUTE_STYLE_COLORS.ice!,
  aid: ROUTE_STYLE_COLORS.aid!,
  dry: ROUTE_STYLE_COLORS.dry!,
  toprope: ROUTE_STYLE_COLORS.toprope!,
  deepwater: ROUTE_STYLE_COLORS.deepwater!,
};

export const STAT_STYLE_ORDER: StatStyleKey[] = [
  "sport",
  "viaferrata",
  "trad",
  "mixed",
  "unknown",
  "boulder",
  "ice",
  "toprope",
  "deepwater",
  "aid",
  "dry",
];

export type StatGradeType = Exclude<GradeType, "danger">;

export interface StatStyleSummary {
  style: StatStyleKey;
  total: number;
  ungraded: number;
  grades: Record<string, number>;
}

export interface StatDisciplineSummary {
  type: StatGradeType;
  total: number;
  ungraded: number;
  styles: StatStyleSummary[];
}

export interface SectorStats {
  total: number;
  gyms: number;
  ungraded: number;
  disciplines: StatDisciplineSummary[];
}

export function classifyClimbStyle(tags: Record<string, string> | undefined): StatStyleKey {
  if (!tags) return "unknown";
  if (tags["climbing:mixed"] === "yes" || tags["climbing:grade:mixed"]) return "mixed";
  if (isTradRoute(tags)) return "trad";
  const style = extractRouteStyle(tags);
  if (
    style === "viaferrata" ||
    style === "boulder" ||
    style === "ice" ||
    style === "aid" ||
    style === "dry" ||
    style === "toprope" ||
    style === "deepwater"
  ) {
    return style;
  }
  return tags["climbing:sport"] === "yes" ? "sport" : "unknown";
}

function disciplineForFeature(feature: OsmFeature, style: StatStyleKey): StatGradeType | undefined {
  if (featureToTypeOSM(feature) !== "route") {
    const isGradedBoulder = featureToTypeOSM(feature) === "area" && feature.tags?.climbing === "boulder";
    if (!isGradedBoulder) return;
  }
  if (style === "boulder") return "boulder";
  if (style === "ice" || style === "mixed" || style === "dry") return "ice";
  if (style === "aid") return "aid";
  if (style === "viaferrata") return "viaFerrata";
  const parsed = getGrade(feature.tags ?? {});
  const gradeType = parsed && parsed.v.scale !== "unknown" ? getScale(parsed.v.scale)?.gradeType : undefined;
  if (gradeType && gradeType !== "danger") return gradeType;
  return "route";
}

function styleForDiscipline(type: StatGradeType, style: StatStyleKey): StatStyleKey {
  if (type === "route") {
    return style === "sport" || style === "trad" || style === "toprope" || style === "deepwater"
      ? style
      : "unknown";
  }
  if (type === "boulder") return "boulder";
  if (type === "ice") return style === "mixed" || style === "dry" ? style : "ice";
  if (type === "aid") return "aid";
  return "viaferrata";
}

/** The discipline a climbing style belongs to, as used by the sector and logbook charts (issue #413) */
export function disciplineForStyle(style: StatStyleKey): StatGradeType {
  if (style === "boulder") return "boulder";
  if (style === "ice" || style === "mixed" || style === "dry") return "ice";
  if (style === "aid") return "aid";
  if (style === "viaferrata") return "viaFerrata";
  return "route";
}

/**
 * The climbing style a grade scale determines by itself, when it does (issue #413): route-family
 * scales (French, YDS, ...) do not tell sport from trad, so they return undefined.
 */
export function styleFromGradeScale(scale: ScaleId | "unknown" | undefined): StatStyleKey | undefined {
  if (scale === "Mixed") return "mixed";
  if (scale === "DryTooling") return "dry";
  const gradeType = scale && scale !== "unknown" ? getScale(scale)?.gradeType : undefined;
  if (gradeType === "boulder") return "boulder";
  if (gradeType === "ice") return "ice";
  if (gradeType === "aid") return "aid";
  if (gradeType === "viaFerrata") return "viaferrata";
  return undefined;
}

export function emptySectorStats(): SectorStats {
  return { total: 0, gyms: 0, ungraded: 0, disciplines: [] };
}

export function computeClimbStats(feature: OsmFeature): SectorStats {
  if (featureToTypeOSM(feature) === "gym") return { total: 0, gyms: 1, ungraded: 0, disciplines: [] };
  const style = classifyClimbStyle(feature.tags);
  const type = disciplineForFeature(feature, style);
  if (!type) return emptySectorStats();

  const parsed = getGrade(feature.tags ?? {})?.v;
  const reference =
    parsed && parsed.scale !== "unknown" && getScale(parsed.scale)?.gradeType === type
      ? getReference(parsed.v, parsed.scale)
      : undefined;
  const referenceFor = (gradeType: StatGradeType): number | undefined => {
    for (const [tag, scaleId] of gradeTags) {
      if (getScale(scaleId)?.gradeType !== gradeType || !feature.tags?.[tag]) continue;
      const rank = getReference(feature.tags[tag]!, scaleId);
      if (rank !== undefined) return rank;
    }
  };
  const memberships = new Map<
    StatGradeType,
    { type: StatGradeType; style: StatStyleKey; reference: number | undefined }
  >();
  const addMembership = (type: StatGradeType, style: StatStyleKey) => {
    const normalized = styleForDiscipline(type, style);
    memberships.set(type, {
      type,
      style: normalized,
      reference: referenceFor(type) ?? (type === disciplineForFeature(feature, normalized) ? reference : undefined),
    });
  };
  addMembership(type, style);
  if (feature.tags?.["climbing:trad"] === "yes" && type !== "route") {
    addMembership("route", "trad");
  }
  if (
    (feature.tags?.["climbing:boulder"] === "yes" ||
      feature.tags?.climbing === "boulder" ||
      feature.tags?.climbing === "bouldering" ||
      referenceFor("boulder") !== undefined) &&
    type !== "boulder"
  ) {
    addMembership("boulder", "boulder");
  }
  if ((feature.tags?.["climbing:aid"] === "yes" || feature.tags?.["climbing:grade:aid"]) && type !== "aid") {
    addMembership("aid", "aid");
  }
  return {
    total: 1,
    gyms: 0,
    ungraded: reference === undefined ? 1 : 0,
    disciplines: [...memberships.values()].map((membership) => ({
      type: membership.type,
      total: 1,
      ungraded: membership.reference === undefined ? 1 : 0,
      styles: [
        {
          style: membership.style,
          total: 1,
          ungraded: membership.reference === undefined ? 1 : 0,
          grades:
            membership.reference === undefined || (membership.style === "unknown" && membership.type !== "route")
              ? {}
              : { [membership.reference]: 1 },
        },
      ],
    })),
  };
}

/** Purely merges immutable subtree aggregates without retaining source features. */
export function mergeSectorStats(summaries: SectorStats[]): SectorStats {
  const result = emptySectorStats();
  const disciplines = new Map<StatGradeType, StatDisciplineSummary>();
  const styles = new Map<string, StatStyleSummary>();
  for (const summary of summaries) {
    result.total += summary.total;
    result.gyms += summary.gyms;
    result.ungraded += summary.ungraded;
    for (const discipline of summary.disciplines) {
      const target =
        disciplines.get(discipline.type) ??
        disciplines.set(discipline.type, { type: discipline.type, total: 0, ungraded: 0, styles: [] }).get(discipline.type)!;
      target.total += discipline.total;
      target.ungraded += discipline.ungraded;
      for (const style of discipline.styles) {
        const normalizedStyle = styleForDiscipline(discipline.type, style.style);
        const key = `${discipline.type}:${normalizedStyle}`;
        let targetStyle = styles.get(key);
        if (!targetStyle) {
          targetStyle = { style: normalizedStyle, total: 0, ungraded: 0, grades: {} };
          styles.set(key, targetStyle);
          target.styles.push(targetStyle);
        }
        targetStyle.total += style.total;
        targetStyle.ungraded += style.ungraded;
        for (const [reference, count] of Object.entries(style.grades)) {
          targetStyle.grades[reference] = (targetStyle.grades[reference] ?? 0) + count;
        }
      }
    }
  }
  result.disciplines = [...disciplines.values()]
    .map((discipline) => ({
      ...discipline,
      styles: discipline.styles.sort((a, b) => {
        if (a.style === "unknown") return 1;
        if (b.style === "unknown") return -1;
        return STAT_STYLE_ORDER.indexOf(a.style) - STAT_STYLE_ORDER.indexOf(b.style);
      }),
    }))
    .sort((a, b) => ["route", "boulder", "ice", "aid", "viaFerrata"].indexOf(a.type) - ["route", "boulder", "ice", "aid", "viaFerrata"].indexOf(b.type));
  return result;
}

export function computeSectorStats(features: OsmFeature[]): SectorStats {
  return mergeSectorStats(features.map(computeClimbStats));
}

/** Number of coarse difficulty levels: up to each of the four checkpoints (beginner,
 * intermediate, advanced, pro) plus everything harder (issue #762 followup) */
export const DIFFICULTY_LEVEL_COUNT = 5;

/**
 * Aggregates a reference rank into the coarse difficulty level of its grade type (issue #762
 * followup): the checkpoints are the ones of the climb's own grading system (DIFFICULTY_RANGE),
 * so an easy ice climb and an easy route land in the same level and get the same color. The raw
 * reference ranks of the different families are not comparable (the ice ranking spans 0..42 while
 * the route one starts its beginner level at 40), so the ranks must never be colored directly
 * across families.
 */
export function difficultyLevel(reference: number, gradeType: GradeType): number {
  const range = DIFFICULTY_RANGE[gradeType];
  if (reference <= range.beginner) return 0;
  if (reference <= range.intermediate) return 1;
  if (reference <= range.advanced) return 2;
  if (reference <= range.pro) return 3;
  return 4;
}

export interface GradeBin {
  id: string;
  label: string;
  min: number;
  max: number;
}

const BIN_ANCHORS: Record<ScaleId, [label: string, upperGrade: string | undefined][]> = {
  French: [
    ["≤4", "4c+/5a"],
    ["5", "5c+/6a"],
    ["6", "6c+/7a"],
    ["7", "7c+/8a"],
    ["≥8", undefined],
  ],
  YDS: [
    ["≤5.8", "5.8+"],
    ["5.9", "5.9+/5.10a"],
    ["5.10", "5.10d/5.11a"],
    ["5.11", "5.11d/5.12a"],
    ["5.12", "5.12d/5.13a"],
    ["5.13", "5.13d/5.14a"],
    ["≥5.14", undefined],
  ],
  UIAA: [["≤4", "4+"], ["5", "5+"], ["6", "6+"], ["7", "7+"], ["8", "8+"], ["≥9", undefined]],
  Saxon: [["≤V", "V"], ["VI-VII", "VIIc"], ["VIII", "VIIIc"], ["IX", "IXc"], ["X", "Xc"], ["≥XI", undefined]],
  UKTech: [["≤4c", "4c"], ["5", "5c"], ["6", "6c"], ["≥7a", undefined]],
  Scandinavian: [["≤4", "4+"], ["5", "5+"], ["6", "6+"], ["7", "7+"], ["8", "8+"], ["≥9", undefined]],
  Ewbank: [["≤10", "10"], ["11-15", "15"], ["16-20", "20"], ["21-25", "25"], ["26-30", "30"], ["≥31", undefined]],
  Polish: [
    ["≤IV", "IV+"],
    ["V", "V+"],
    ["VI.1", "VI.1+"],
    ["VI.2-4", "VI.4+"],
    ["VI.5-6", "VI.6+"],
    ["≥VI.7", undefined],
  ],
  FB: [["≤4", "4C+/5A"], ["5", "5C+/6A"], ["6", "6C+/7A"], ["7", "7C+/8A"], ["≥8", undefined]],
  Hueco: [["≤V0", "V0+"], ["V1-2", "V2"], ["V3-4", "V4"], ["V5-6", "V6"], ["V7-8", "V8"], ["V9-10", "V10"], ["≥V11", undefined]],
  WI: [["≤WI2", "WI2+"], ["WI3", "WI3+"], ["WI4", "WI4+"], ["WI5", "WI5+"], ["WI6", "WI6+"], ["≥WI7", undefined]],
  Mixed: [["≤M2", "M2+"], ["M3", "M3+"], ["M4", "M4+"], ["M5", "M5+"], ["M6", "M6+"], ["≥M7", undefined]],
  DryTooling: [["≤D2", "D2+"], ["D3", "D3+"], ["D4", "D4+"], ["D5", "D5+"], ["D6", "D6+"], ["≥D7", undefined]],
  Aid: [["A0", "A0"], ["A1", "A1"], ["A2", "A2"], ["A3", "A3"], ["A4", "A4"], ["≥A5", undefined]],
  CleanAid: [["C0", "C0"], ["C1", "C1"], ["C2", "C2"], ["≥C3", undefined]],
  Huesler: [["K1", "K1"], ["K2", "K2"], ["K3", "K3"], ["K4", "K4"], ["K5", "K5"], ["≥K6", undefined]],
  Schall: [["F", "F"], ["PD", "PD"], ["AD", "AD"], ["D", "D"], ["TD", "TD"], ["≥ED", undefined]],
  FrenchAlpinism: [["F", "F"], ["PD", "PD"], ["AD", "AD"], ["D", "D"], ["TD", "TD"], ["≥ED", undefined]],
  SAC: [["T1", "T1"], ["T2", "T2"], ["T3", "T3"], ["T4", "T4"], ["T5", "T5"], ["≥T6", undefined]],
  UKAdj: [],
  YDSDanger: [],
};

/** Coarse bins based on the visible structure of the selected grading scale. */
export function getGradeBins(scaleId: ScaleId): GradeBin[] {
  let previousMax = Number.NEGATIVE_INFINITY;
  return BIN_ANCHORS[scaleId].map(([label, upperGrade], index) => {
    const upper = upperGrade === undefined ? Number.POSITIVE_INFINITY : getReference(upperGrade, scaleId);
    if (upper === undefined) throw new Error(`Unknown grade ${upperGrade} in ${scaleId} bin profile`);
    const bin = { id: `${scaleId}:${index}`, label, min: previousMax, max: upper };
    previousMax = upper;
    return bin;
  });
}

export function countInGradeBin(stats: StatDisciplineSummary, bin: GradeBin, style?: StatStyleKey): number {
  let count = 0;
  for (const entry of stats.styles) {
    if (style && entry.style !== style) continue;
    for (const [rank, amount] of Object.entries(entry.grades)) {
      const reference = Number(rank);
      if (reference > bin.min && reference <= bin.max) count += amount;
    }
  }
  return count;
}
