import type { DataJSON } from "@bloknote/common";
import type { Key, OsmFeature, OsmNode, OsmRelation, OsmWay, Tags } from "osm-api";
import type { DataTree } from "#lib/types.js";
import {
  classifyClimbStyle,
  climbingStyles,
  featureToTypeOSM,
  getGrade,
  getTagRule,
  gradeTags,
  isProjectRoute,
  isViaFerrata,
  parseClimbingLength,
  scaleIdToTag,
  styleFromGradeScale,
} from "@bloknote/osm-climbing";
import { findDuplicatedRoutePartNames, isRouteBottom, isRoutePartOf } from "./route-parts.js";
import { getName } from "./data.js";
import { getParentSlug } from "#lib/helpers/slug.js";
import { getDefaultGradingScales } from "./region-grading.js";
import { getScale, getReference, type ScaleId } from "@bloknote/holy-grade";

export type DiagnosticSeverity = "error" | "warning";
export type DiagnosticStatus = "clean" | DiagnosticSeverity;

export interface DiagnosticPatch {
  set?: Partial<Record<Key, string>>;
  remove?: Key[];
  /**
   * Moves route-level tags from a bottom/top point to its parent route way (issue #665): the way
   * receives `set` and the point loses `remove`. The way is the tree parent of the point.
   */
  moveToParentWay?: { set: Partial<Record<Key, string>>; remove: Key[] };
  /**
   * Slugs of relations the diagnosed element must be removed from, as a member (issue #278):
   * used by the "route in multiple sectors" fixes.
   */
  removeFromRelations?: string[];
  /**
   * Replaces the member `from` of the relation at `relationSlug` with `to` (issue #392): a route
   * mapped as a way must be referenced by its sector through the whole way, not one of its nodes.
   */
  replaceRelationMemberIn?: {
    relationSlug: string;
    from: RelationMemberRef;
    to: RelationMemberRef;
  };
  /**
   * Splits a route carrying grades of different disciplines (issue #477): a new route node is
   * created in the same parent, receiving the moved grade and its style tag, which are removed
   * from the original route. Only offered for node routes.
   */
  splitRoute?: {
    /** The grade tag moved to the new route (e.g. climbing:grade:wi) */
    gradeKey: Key;
    /** The style tag set on the new route (e.g. climbing:ice), when the grade determines one */
    styleKey?: Key;
  };
  /**
   * Grade keys to remove from a node of a route way (issue #392): the node only carries the way
   * geometry and is usually not part of the data tree, so it is edited outside of it.
   */
  wayNodeRemove?: { id: number; keys: Key[] };
  /**
   * Creates `count` new route nodes in the diagnosed area (issue #605), each receiving the `set`
   * tags: offered when an area carries route count tags (climbing:sport=4, ...) instead of the
   * actual routes.
   */
  createRoutes?: { count: number; set?: Partial<Record<Key, string>> };
}

export interface DiagnosticFix {
  label: string;
  patch: DiagnosticPatch;
}

export type DiagnosticResolver = "climbing-style" | "grade" | "name";

/** A typed OSM element reference, as found in relation members */
export interface RelationMemberRef {
  type: "node" | "way" | "relation";
  id: number;
}

/**
 * Live OSM API data used by the route-way diagnostics (issue #392): which climbing route ways
 * contain the route nodes of the subtree, and the tagged nodes of the route ways of the subtree.
 * Empty maps offline, where these diagnostics are simply not shown.
 */
export interface WayDiagnosticsContext {
  /** Climbing route ways containing each node id */
  routeWaysByNodeId: Map<number, OsmWay[]>;
  /** Nodes (with their tags) of each climbing route way of the subtree, by way id */
  nodesByWayId: Map<number, OsmNode[]>;
}

export interface TagDiagnostic {
  id: string;
  severity: DiagnosticSeverity;
  title: string;
  description: string;
  tags: Key[];
  fixes?: DiagnosticFix[];
  resolver?: DiagnosticResolver;
}

export function diagnosticFixesForPlace(
  diagnostic: TagDiagnostic,
  slug: string,
): DiagnosticFix[] {
  const fixes = diagnostic.fixes ?? [];
  if (diagnostic.id !== "duplicate:grades") return fixes;

  const scales = diagnostic.tags
    .map((tag) => gradeTags.find(([gradeTag]) => gradeTag === tag)?.[1])
    .filter((scale): scale is ScaleId => scale !== undefined);
  const discipline = scales.map((scale) => getScale(scale)?.gradeType).find(Boolean);
  const defaults = getDefaultGradingScales(slug);
  const preferred =
    discipline === "boulder"
      ? defaults.boulder
      : discipline === "viaFerrata"
        ? "Huesler"
        : defaults.route;
  const preferredTag = gradeTags
    .filter(([, scale]) => scale === preferred)
    .map(([tag]) => tag)
    .find((tag) => diagnostic.tags.includes(tag));
  if (!preferredTag) return fixes;
  const preferredFix = fixes.find((fix) => !fix.patch.remove?.includes(preferredTag));
  return preferredFix ? [preferredFix] : fixes;
}

const GRADE_KEYS: Key[] = ["climbing:grade", ...gradeTags.map(([key]) => key)];
/**
 * Route-level tags: the whole route way carries them, its bottom/top points only carry the
 * geometry and the route_bottom/route_top role (issue #665)
 */
const ROUTE_LEVEL_TAG_KEYS: Key[] = [
  "sport",
  "climbing:pitches",
  ...GRADE_KEYS,
  ...climbingStyles.map(([style]) => `climbing:${style}` as Key),
];
const SECONDARY_GRADE_KEYS = new Set<Key>(["climbing:grade:british_adjectival", "climbing:grade:yds_danger"]);
/** Tags set to their implicit default value: they carry no information and should be removed (issue #233) */
const REDUNDANT_DEFAULT_TAGS: [Key, string][] = [["deepwater", "no"]];
const nonEmpty = (value: string | undefined): value is string => value !== undefined && value.trim() !== "";

export function getAreaKindLabel(feature: OsmFeature): string {
  const climbing = feature.tags?.climbing?.split(";").map((s) => s.trim()) ?? [];
  if (climbing.includes("crag")) return "Crag";
  if (climbing.includes("boulder") || climbing.includes("bouldering")) return "Boulder";
  return "Area";
}

export function getFeatureDiagnostics(
  feature: OsmFeature,
  children?: OsmFeature[],
  parent?: OsmFeature,
): TagDiagnostic[] {
  const tags: Tags = feature.tags ?? {};
  const featureType = featureToTypeOSM(feature);
  const routePartOfParent = isRoutePartOf(feature, parent);
  const diagnostics: TagDiagnostic[] = [];

  for (const [key, defaultValue] of REDUNDANT_DEFAULT_TAGS) {
    if (tags[key] !== defaultValue) continue;
    diagnostics.push({
      id: `useless:${key}`,
      severity: "warning",
      title: `Useless "${key}=${defaultValue}" tag`,
      description: `"${key}=${defaultValue}" is the default value: it carries no information and should be removed.`,
      tags: [key],
      fixes: [{ label: `Remove ${key}`, patch: { remove: [key] } }],
    });
  }

  for (const rawKey of Object.keys(tags)) {
    const key = rawKey as Key;
    const value = tags[key];
    if (value === undefined) continue;
    const rule = getTagRule(featureType, key);
    if (!rule) continue;

    if (typeof rule === "object") {
      const fixes: DiagnosticFix[] = [];
      if (key === "ele" && featureType === "route" && !nonEmpty(tags["climbing:length"])) {
        const parsedLength = parseClimbingLength(value);
        if (parsedLength && parsedLength.meters > 0) {
          const metersStr = Number(parsedLength.meters.toFixed(2)).toString();
          fixes.push({
            label: `Move to climbing:length=${metersStr}`,
            patch: { set: { "climbing:length": metersStr }, remove: ["ele"] },
          });
        }
      }
      fixes.push({ label: `Remove ${key}`, patch: { remove: [key] } });
      diagnostics.push({
        id: `deprecated:${key}`,
        severity: "warning",
        title: `Deprecated tag "${key}"`,
        description: rule.deprecated,
        tags: [key],
        fixes,
      });
    } else if (!rule(value)) {
      // climbing:multipitch=1 (issue #605): a route with a single pitch is not a multi-pitch, and
      // the generic "invalid value" message would not explain that. Areas are skipped here: a
      // numeric multipitch tag on an area is a route count, reported by the summary-tag
      // diagnostic below.
      if (key === "climbing:multipitch" && /^\d+$/.test(value.trim())) {
        if (featureType === "route") {
          diagnostics.push({
            id: "invalid:climbing:multipitch-numeric",
            severity: "error",
            title: `"climbing:multipitch=${value.trim()}" does not make sense`,
            description: `A route is a multi-pitch or it is not: climbing:multipitch should only hold "yes", on multi-pitch routes. ${
              Number(value) > 1
                ? `The number of pitches is already carried by climbing:pitches=${value.trim()}.`
                : "A route with one pitch cannot be a multi-pitch."
            } The fix is to remove the climbing:multipitch key.`,
            tags: ["climbing:multipitch"],
            fixes: [{ label: "Remove climbing:multipitch", patch: { remove: ["climbing:multipitch"] } }],
          });
        }
        continue;
      }
      const fixes: DiagnosticFix[] = [];
      // sport=ice_climbing is a common legacy variant of tagging ice climbing (issue #604): offer
      // the proper form instead of just dropping the tag
      if (key === "sport" && value.split(";").map((s) => s.trim()).includes("ice_climbing")) {
        fixes.push({
          label: "Set sport=climbing and climbing:ice=yes",
          patch: { set: { sport: "climbing", "climbing:ice": "yes" } },
        });
      }
      if (key === "climbing:length") {
        const parsedLength = parseClimbingLength(value);
        if (parsedLength && parsedLength.meters > 0) {
          const metersStr = Number(parsedLength.meters.toFixed(2)).toString();
          fixes.push({ label: `Normalize to ${metersStr} m`, patch: { set: { "climbing:length": metersStr } } });
        }
      }
      if (key === "height") {
        // height carries a bare number of meters: offer to strip the unit ("30 m" → 30, issue #557)
        const parsedHeight = parseClimbingLength(value);
        if (parsedHeight && parsedHeight.meters > 0) {
          const metersStr = Number(parsedHeight.meters.toFixed(2)).toString();
          fixes.push({ label: `Set height to ${metersStr}`, patch: { set: { height: metersStr } } });
        }
      }
      // All the fixing options should be presented (issue #559): dropping the invalid tag is
      // always possible, and makes diagnostics without a normalization fix fixable at all
      fixes.push({ label: `Remove ${key}`, patch: { remove: [key] } });
      diagnostics.push({
        id: `invalid:${key}`,
        severity: "error",
        title: `Invalid value for "${key}"`,
        description: `"${value}" is not a valid value for ${key}.`,
        tags: [key],
        fixes,
      });
    }
  }

  // highway=via_ferrata elements do not need sport=climbing, per
  // https://wiki.openstreetmap.org/wiki/Tag:highway%3Dvia_ferrata (issue #251). Legacy
  // sport=ice_climbing is handled by the invalid:sport diagnostic with its own fix (issue #604)
  if (
    !routePartOfParent &&
    featureType &&
    tags.sport !== "climbing" &&
    tags.highway !== "via_ferrata" &&
    !tags.sport?.includes("ice_climbing")
  ) {
    diagnostics.push({
      id: "missing:sport",
      severity: "warning",
      title: 'Missing "sport=climbing"',
      description: "Climbing elements on OpenStreetMap should carry sport=climbing.",
      tags: ["sport"],
      fixes: [{ label: "Set sport=climbing", patch: { set: { sport: "climbing" } } }],
    });
  }

  if (!routePartOfParent && !nonEmpty(tags.name) && tags.playground !== "climbingwall") {
    diagnostics.push({
      id: "missing:name",
      severity: "warning",
      title: 'Missing "name" tag',
      description: "This feature has no name tag.",
      tags: ["name"],
      resolver: "name",
    });
  }

  const presentGradeKeys = GRADE_KEYS.filter((k) => nonEmpty(tags[k]));
  const primaryGradeKeys = presentGradeKeys.filter((k) => !SECONDARY_GRADE_KEYS.has(k));

  if (!routePartOfParent && featureType === "route" && classifyClimbStyle(tags) === "unknown") {
    // A grade whose scale determines a style (Fontainebleau → boulder, WI → ice, ...) allows a
    // one-click fix; route-family grades leave the choice to the style picker (issue #413)
    const parsed = getGrade(tags);
    const inferred = styleFromGradeScale(parsed?.v.scale);
    const styleTag = inferred && inferred !== "viaferrata" ? (`climbing:${inferred}` as Key) : undefined;
    diagnostics.push({
      id: "missing:climbing-style",
      severity: "warning",
      title: "Unknown climbing style",
      description:
        "This route is neither sport, trad, top-rope, deep-water, boulder, ice, mixed, dry-tooling, aid, nor via ferrata. Add its climbing style so it can be filtered accurately.",
      tags: ["climbing:sport", "climbing:trad"],
      fixes: styleTag
        ? [
            {
              label: `Set ${styleTag}=yes (from the ${parsed!.v.scale} grade)`,
              patch: { set: { [styleTag]: "yes" } },
            },
          ]
        : undefined,
      resolver: "climbing-style",
    });
  }

  // Route-level tags belong on the parent route way: a bottom/top point carrying them duplicates
  // the way's tagging, and the fixes move them to the way or drop the duplicates (issue #665)
  if (routePartOfParent && parent) {
    const pointLabel = isRouteBottom(feature) ? "bottom" : "top";
    const misplaced = ROUTE_LEVEL_TAG_KEYS.filter((key) => nonEmpty(tags[key]));
    if (misplaced.length > 0) {
      diagnostics.push({
        id: "route-tags-on-point",
        severity: "warning",
        title: `Route tags on the ${pointLabel} point`,
        description: `This point only carries the position of the ${pointLabel} of the route: the route way "${getName(parent) ?? `way ${parent.id}`}" should hold the route tags like the grade and the style.`,
        tags: misplaced,
        fixes: misplaced.map((key) =>
          nonEmpty(parent.tags?.[key])
            ? { label: `Remove ${key} (the way already carries it)`, patch: { remove: [key] } satisfies DiagnosticFix["patch"] }
            : {
                label: `Move ${key}=${tags[key]} to the way`,
                patch: { moveToParentWay: { set: { [key]: tags[key]! }, remove: [key] } } satisfies DiagnosticFix["patch"],
              },
        ),
      });
    }
  }

  const gradesByFamily = new Map<string, Key[]>();
  for (const key of primaryGradeKeys) {
    // sac_scale describes the alpine approach/hiking difficulty of a via ferrata. Keep the tag
    // and its diagnostics, but do not treat it as a second technical via-ferrata grade.
    if (key === "sac_scale" && isViaFerrata(tags)) continue;
    const scaleId =
      key === "climbing:grade"
        ? getGrade({ "climbing:grade": tags[key]! })?.v.scale
        : gradeTags.find(([tag]) => tag === key)?.[1];
    const family = scaleId && scaleId !== "unknown" ? getScale(scaleId)?.gradeType : "generic";
    const group = gradesByFamily.get(family ?? "generic") ?? [];
    group.push(key);
    gradesByFamily.set(family ?? "generic", group);
  }
  for (const familyKeys of gradesByFamily.values()) {
    if (familyKeys.length < 2) continue;
    diagnostics.push({
      id: "duplicate:grades",
      severity: "error",
      title: "Multiple grades set",
      description: `Found multiple grades for the same climbing family: ${familyKeys
        .map((key) => `${key}=${tags[key]}`)
        .join(", ")}.`,
      tags: familyKeys,
      fixes: familyKeys.map((keepKey) => ({
        label: `Keep ${keepKey} (${tags[keepKey]})`,
        patch: { remove: familyKeys.filter((key) => key !== keepKey) },
      })),
    });
  }

  // Grades of different disciplines on the same route (issue #477): a sport and an ice grade
  // describe two different climbs, with descriptions and pictures that cannot fit both. Aid
  // ratings are the exception (an aid rating on a free climb is a valid combination): the
  // recommended fix is then to keep the free grade and mention the aid rating in the description.
  const families = [...gradesByFamily.entries()]
    .filter(([family]) => family !== "generic")
    .map(([family, keys]) => {
      const scaleId = keys[0] === "climbing:grade" ? undefined : gradeTags.find(([tag]) => tag === keys[0])?.[1];
      return { family, keys, style: styleFromGradeScale(scaleId as ScaleId | undefined) };
    });
  if (families.length > 1) {
    const listed = families.flatMap((f) => f.keys.map((key) => `${key}=${tags[key]}`));
    diagnostics.push({
      id: "duplicate:disciplines",
      severity: "error",
      title: "Grades of different disciplines",
      description: `Found grades of different disciplines: ${listed.join(", ")}. These describe different climbs: split the route in two (one per style), or keep the most relevant grade and mention the other one in the description (e.g. an aid rating on a free route).`,
      tags: families.flatMap((f) => f.keys),
      fixes: [
        ...families.map((keep) => ({
          label: `Keep only the ${keep.family} grade (${keep.keys.map((key) => tags[key]).join(", ")})`,
          patch: { remove: families.filter((f) => f !== keep).flatMap((f) => f.keys) } as DiagnosticPatch,
        })),
        // Splitting needs a style the moved grade determines on its own (ice, boulder, mixed...):
        // route-family grades say nothing about the style of the new route. Only node routes with
        // a parent can be split: a way cannot be duplicated as a node from here.
        ...(feature.type === "node" && parent !== undefined
          ? families
              .filter((f) => f.style && f.style !== "viaferrata" && f.style !== "aid")
              .map((move) => ({
                label: `Split in 2: move the ${move.family} grade (${move.keys.map((key) => tags[key]).join(", ")}) to a new route`,
                patch: {
                  splitRoute: {
                    gradeKey: move.keys[0]!,
                    styleKey: `climbing:${move.style}` as Key,
                  },
                } as DiagnosticPatch,
              }))
          : []),
      ],
    });
  }

  if (nonEmpty(tags["climbing:grade"])) {
    const parsed = getGrade({ "climbing:grade": tags["climbing:grade"] });
    const fixes: DiagnosticFix[] = [];
    if (parsed && parsed.v.scale !== "unknown") {
      const targetKey = scaleIdToTag(parsed.v.scale);
      if (targetKey) {
        fixes.push({
          label: `Use ${targetKey}=${parsed.v.v}`,
          patch: { set: { [targetKey]: parsed.v.v }, remove: ["climbing:grade"] },
        });
      }
    }
    diagnostics.push({
      id: "generic:climbing:grade",
      severity: "warning",
      title: 'Generic "climbing:grade" tag',
      description:
        "Use a scale-specific tag (such as climbing:grade:french or climbing:grade:yds) instead of climbing:grade.",
      tags: ["climbing:grade"],
      // Both options are presented (issue #559): moving to the scale-specific tag, or simply
      // dropping the generic one
      fixes: [
        ...(fixes.length > 0 ? fixes : []),
        { label: "Remove climbing:grade", patch: { remove: ["climbing:grade"] } },
      ],
    });
  }

  // OSM's via_ferrata_scale holds the bare numeric grade: common variants like "K3", "2-3" or
  // "K3+/K4" are accepted and displayed, but a fix offers the canonical form (issue #397)
  if (nonEmpty(tags.via_ferrata_scale)) {
    const normalized = getScale("Huesler")?.normalize(tags.via_ferrata_scale);
    if (normalized && normalized !== tags.via_ferrata_scale) {
      diagnostics.push({
        id: "nonstandard:via_ferrata_scale",
        severity: "warning",
        title: 'Non-standard "via_ferrata_scale" value',
        description: `"${tags.via_ferrata_scale}" is understood, but OSM's via_ferrata_scale should hold the bare numeric grade ("${normalized}").`,
        tags: ["via_ferrata_scale"],
        fixes: [
          { label: `Normalize to ${normalized}`, patch: { set: { via_ferrata_scale: normalized } } },
          // Both options are presented (issue #559)
          { label: "Remove via_ferrata_scale", patch: { remove: ["via_ferrata_scale"] } },
        ],
      });
    }
  }

  const project = isProjectRoute(tags);
  if (!routePartOfParent && featureType === "route" && project && presentGradeKeys.length > 0) {
    diagnostics.push({
      id: "conflict:project-grade",
      severity: "error",
      title: "Project has a grade set",
      description: `This route is named "${tags.name}" but has a grade assigned (${presentGradeKeys.map((k) => tags[k]).join(", ")}). Projects are typically unclimbed and ungraded.`,
      tags: presentGradeKeys,
      fixes: [{ label: "Remove grade", patch: { remove: presentGradeKeys } }],
    });
  } else if (!routePartOfParent && featureType === "route" && !project && presentGradeKeys.length === 0) {
    // A via ferrata graded only with the SAC hiking scale is not "missing" a grade (issue #234)
    if (!(isViaFerrata(tags) && nonEmpty(tags.sac_scale))) {
      diagnostics.push({
        id: "missing:grade",
        severity: "warning",
        title: "Missing grade",
        description: "This route does not have a grade tag.",
        tags: [],
        resolver: "grade",
      });
    }
  }

  if (nonEmpty(tags.phone) && nonEmpty(tags["contact:phone"])) {
    diagnostics.push({
      id: "duplicate:phone",
      severity: "warning",
      title: "Duplicate phone tags",
      description: `Both phone (${tags.phone}) and contact:phone (${tags["contact:phone"]}) are set.`,
      tags: ["phone", "contact:phone"],
      fixes: [
        { label: "Keep phone", patch: { remove: ["contact:phone"] } },
        { label: "Keep contact:phone", patch: { remove: ["phone"] } },
      ],
    });
  }

  const websiteKeys = (["website", "contact:website", "url"] as Key[]).filter((k) => nonEmpty(tags[k]));
  if (websiteKeys.length > 1) {
    diagnostics.push({
      id: "duplicate:website",
      severity: "warning",
      title: "Duplicate website tags",
      description: `Multiple website tags set: ${websiteKeys.join(", ")}.`,
      tags: websiteKeys,
      fixes: websiteKeys.map((keepKey) => ({
        label: `Keep ${keepKey}`,
        patch: { remove: websiteKeys.filter((k) => k !== keepKey) },
      })),
    });
  }

  const emailKeys = (["email", "contact:email"] as Key[]).filter((k) => nonEmpty(tags[k]));
  if (emailKeys.length > 1) {
    diagnostics.push({
      id: "duplicate:email",
      severity: "warning",
      title: "Duplicate email tags",
      description: `Both email (${tags.email}) and contact:email (${tags["contact:email"]}) are set.`,
      tags: emailKeys,
      fixes: emailKeys.map((keepKey) => ({
        label: `Keep ${keepKey}`,
        patch: { remove: emailKeys.filter((k) => k !== keepKey) },
      })),
    });
  }

  const pitches = Number(tags["climbing:pitches"]?.trim());
  if (featureType === "route" && Number.isInteger(pitches) && pitches > 1 && tags["climbing:multipitch"] !== "yes") {
    diagnostics.push({
      id: "missing:multipitch-tag",
      severity: "warning",
      title: 'Missing "climbing:multipitch=yes"',
      description: `This route has ${pitches} pitches but is not tagged with climbing:multipitch=yes.`,
      tags: ["climbing:pitches", "climbing:multipitch"],
      fixes: [{ label: "Set climbing:multipitch=yes", patch: { set: { "climbing:multipitch": "yes" } } }],
    });
  }

  // "climbing:bolts=yes" is a valid value, but on a sport route it only restates
  // climbing:sport=yes (issue #605): it is only useful with a bolt count
  if (
    featureType === "route" &&
    tags["climbing:bolts"]?.trim().toLowerCase() === "yes" &&
    tags["climbing:sport"] === "yes"
  ) {
    diagnostics.push({
      id: "redundant:climbing:bolts",
      severity: "warning",
      title: 'Redundant "climbing:bolts=yes"',
      description:
        '"climbing:bolts=yes" is valid, but on a sport route it is redundant: the bolts are already implied by climbing:sport=yes. Set the bolt count (e.g. climbing:bolts=7) or remove the tag.',
      tags: ["climbing:bolts"],
      fixes: [{ label: "Remove climbing:bolts", patch: { remove: ["climbing:bolts"] } }],
    });
  }

  if (
    featureType === "area" &&
    tags.climbing === "crag" &&
    children?.some((child) => featureToTypeOSM(child) === "area")
  ) {
    diagnostics.push({
      id: "crag:has-subareas",
      severity: "warning",
      title: "Crag contains sub-areas",
      description:
        "A climbing=crag should only contain routes; use climbing=area when a node contains other areas or crags.",
      tags: ["climbing"],
      fixes: [{ label: "Change to climbing=area", patch: { set: { climbing: "area" } } }],
    });
  }

  // Grade range tags (issue #467): a place advertising climbing:grade:<scale>:min/max must not
  // have child routes graded below the min or above the max. Grades of a different type never
  // mix (issue #555): a boulder grade says nothing about a route range and the other way around.
  if (children && featureType === "area") {
    const routeRefs = new Map<OsmFeature, { value: string; scale: ScaleId; ref: number }[]>();
    for (const child of children) {
      if (featureToTypeOSM(child) !== "route") continue;
      const childTags = child.tags ?? {};
      // Projects are unclimbed: their provisional grade must not count as out of the range
      // (issue #558). They are flagged separately by conflict:project-grade.
      if (isProjectRoute(childTags)) continue;
      const grades: { value: string; scale: ScaleId; ref: number }[] = [];
      for (const key of GRADE_KEYS) {
        const raw = childTags[key];
        if (!nonEmpty(raw)) continue;
        let value = raw;
        let scale: ScaleId | undefined =
          key === "climbing:grade" ? undefined : gradeTags.find(([tag]) => tag === key)?.[1];
        if (key === "climbing:grade") {
          const parsed = getGrade({ "climbing:grade": raw });
          if (!parsed || parsed.v.scale === "unknown") continue;
          value = parsed.v.v;
          scale = parsed.v.scale;
        }
        if (scale === undefined || grades.some((g) => g.scale === scale)) continue;
        const ref = getReference(value, scale);
        if (ref !== undefined) grades.push({ value, scale, ref });
      }
      if (grades.length > 0) routeRefs.set(child, grades);
    }
    for (const [gradeTag, scale] of gradeTags) {
      const family = getScale(scale)?.gradeType;
      const minTag = `${gradeTag}:min` as Key;
      const maxTag = `${gradeTag}:max` as Key;
      const min = nonEmpty(tags[minTag]) ? getReference(tags[minTag]!, scale) : undefined;
      const max = nonEmpty(tags[maxTag]) ? getReference(tags[maxTag]!, scale) : undefined;
      if (min === undefined && max === undefined) continue;
      for (const [child, childGrades] of routeRefs) {
        // The child grade in the scale of the range tag, or in another scale of the same type
        const childGrade =
          childGrades.find((g) => g.scale === scale) ??
          childGrades.find((g) => getScale(g.scale)?.gradeType === family);
        if (!childGrade) continue;
        const below = min !== undefined && childGrade.ref < min;
        const above = max !== undefined && childGrade.ref > max;
        if (!below && !above) continue;
        const tag = below ? minTag : maxTag;
        const childName = getName(child) ?? `route ${child.id}`;
        diagnostics.push({
          id: `grade-range:${tag}:${child.type}-${child.id}`,
          severity: "warning",
          title: `Route "${childName}" is outside the ${tag}`,
          description: `Route "${childName}" is graded ${childGrade.value} (${childGrade.scale}), which is ${
            below ? "below" : "above"
          } the ${tag} of ${tags[below ? minTag : maxTag]}. Remove the range tag, widen it, or fix the route's grade.`,
          tags: [tag],
          // All the fixing options are presented (issue #559): removing the min or max widens the
          // range without inventing a grade value (issue #554), and when the child grade is in the
          // very scale of the range tag, the range can also be widened to include it
          fixes: [
            { label: `Remove ${tag}`, patch: { remove: [tag] } },
            ...(childGrade.scale === scale
              ? [{ label: `Set ${tag} to ${childGrade.value}`, patch: { set: { [tag]: childGrade.value } } }]
              : []),
          ],
        });
      }
    }
  }

  // Areas carrying route summaries instead of routes (issue #605): climbing:<style>=n on an area
  // means "this area holds n routes of that style", and grade range tags on an area without any
  // graded route child describe climbs that are not mapped as elements yet. All of these are
  // warnings asking the mapper to create the actual routes instead.
  if (children && featureType === "area") {
    const counts = climbingStyles.flatMap(([style, label]) => {
      const count = Number(tags[`climbing:${style}`]);
      return Number.isInteger(count) && count > 0 ? [{ style, label, count }] : [];
    });
    const hasGradedRoutes = children.some(
      (child) => featureToTypeOSM(child) === "route" && GRADE_KEYS.some((k) => nonEmpty((child.tags ?? {})[k])),
    );
    const rangeKeys = hasGradedRoutes
      ? []
      : gradeTags
          .flatMap(([gradeTag]) => [`${gradeTag}:min` as Key, `${gradeTag}:max` as Key])
          .filter((tag) => nonEmpty(tags[tag]));
    if (counts.length > 0 || rangeKeys.length > 0) {
      const summaryKeys = [...counts.map((c) => `climbing:${c.style}` as Key), ...rangeKeys];
      diagnostics.push({
        id: "area:summary-tags",
        severity: "warning",
        title: "Route summary tags instead of routes",
        description: `This area describes its routes with summary tags (${summaryKeys
          .map((tag) => `${tag}=${tags[tag]}`)
          .join(", ")}) instead of the routes themselves: climbing:<style>=n means the area holds n routes of that style, and the grade range tags describe the grades of climbs that are not mapped as routes yet. Do you know what these routes are? Adding them as individual route elements with their own tags is better; the summary tags can then be removed.`,
        tags: summaryKeys,
        fixes: [
          ...counts.map(
            (count) =>
              ({
                label: `Create ${count.count} ${count.label} route${count.count > 1 ? "s" : ""}`,
                patch: {
                  createRoutes: { count: count.count, set: { [`climbing:${count.style}`]: "yes" } },
                } satisfies DiagnosticPatch,
              }) satisfies DiagnosticFix,
          ),
          ...summaryKeys.map((tag) => ({ label: `Remove ${tag}`, patch: { remove: [tag] } })),
        ],
      });
    }
  }

  // A multipitch route mapped with a bottom and a top point must only reference one of them in the
  // parent relation (see issue #135)
  if (children) {
    const seenPartIds = new Set<string>();
    for (const name of findDuplicatedRoutePartNames(children)) {
      // Two distinct names can normalize to the same diagnostic id: keep one of them, duplicate
      // ids would break the keyed rendering of the list (issue #605)
      const id = `duplicate:route-parts:${name.trim().toLowerCase().replace(/\s+/g, "-")}`;
      if (seenPartIds.has(id)) continue;
      seenPartIds.add(id);
      diagnostics.push({
        id,
        severity: "warning",
        title: `Route "${name}" has both a bottom and a top point`,
        description:
          "Two points of the same route (climbing=route_bottom and climbing=route_top) are referenced here. Only one of them (usually the bottom) should be a member of this relation: group the bottom and top points in a separate climbing=route relation instead, or leave the top point out of this relation.",
        tags: ["climbing"],
      });
    }
  }

  return diagnostics;
}

/**
 * Diagnostic for a route node that is a member of its sector relation while the route itself is
 * mapped as an OSM way containing that node (issue #392): the sector should reference the whole
 * way, not one of its nodes.
 */
function routeWayMemberNodeDiagnostic(
  feature: OsmFeature,
  parent: OsmRelation,
  parentSlug: string,
  wayContext: WayDiagnosticsContext,
): TagDiagnostic | undefined {
  const ways = wayContext.routeWaysByNodeId.get(feature.id);
  if (!ways || ways.length === 0) return undefined;
  const wayLabel = (way: OsmWay) => getName(way) ?? `way ${way.id}`;
  return {
    id: "way:member-node",
    severity: "warning",
    title: "Route way referenced by one of its nodes",
    description: `This node belongs to ${ways
      .map((way) => `route "${wayLabel(way)}"`)
      .join(", ")}, mapped as a way. A route mapped as a way should be referenced by this sector through the whole way, not one of its nodes.`,
    tags: [],
    fixes: ways.map((way) =>
      parent.members.some((member) => member.type === "way" && member.ref === way.id)
        ? {
            label: `Remove the node member ("${wayLabel(way)}" is already referenced)`,
            patch: { removeFromRelations: [parentSlug] },
          }
        : {
            label: `Reference the whole way "${wayLabel(way)}" instead`,
            patch: {
              replaceRelationMemberIn: {
                relationSlug: parentSlug,
                from: { type: "node", id: feature.id },
                to: { type: "way", id: way.id },
              },
            },
          },
    ),
  };
}

/**
 * Diagnostic for a route way whose grade sits on one of its geometry nodes instead of the way
 * itself (issue #392). Multipitch ways are skipped: every pitch carries its own grade there.
 */
function wayGradeOnNodeDiagnostic(way: OsmFeature, wayContext: WayDiagnosticsContext): TagDiagnostic | undefined {
  const tags: Tags = way.tags ?? {};
  const pitches = Number(tags["climbing:pitches"]?.trim());
  if (tags["climbing:multipitch"] === "yes" || (Number.isInteger(pitches) && pitches > 1)) return undefined;
  if (GRADE_KEYS.some((key) => nonEmpty(tags[key]))) return undefined;
  const gradedNodes = (wayContext.nodesByWayId.get(way.id) ?? []).filter((node) =>
    GRADE_KEYS.some((key) => nonEmpty(node.tags?.[key])),
  );
  if (gradedNodes.length === 0) return undefined;
  return {
    id: "way:grade-on-node",
    severity: "warning",
    title: "Grade set on a node of the way",
    description: `The route is mapped as a way, so the whole way should carry the grade. It is currently set on ${gradedNodes
      .map((node) => getName(node) ?? `node ${node.id}`)
      .join(", ")}.`,
    tags: [],
    fixes: gradedNodes.map((node) => {
      const keys = GRADE_KEYS.filter((key) => nonEmpty(node.tags?.[key]));
      const set = Object.fromEntries(keys.map((key) => [key, node.tags![key]!]));
      return {
        label: `Move the grade from ${getName(node) ?? `node ${node.id}`} to the way`,
        patch: { set, wayNodeRemove: { id: node.id, keys } },
      };
    }),
  };
}

export interface DiagnosticEntry {
  slug: string;
  feature: OsmFeature;
  diagnostics: TagDiagnostic[];
}

/** One aggregated diagnostic of the world scan (issue #468), computed in the database worker */
export interface GlobalDiagnosticStat {
  id: string;
  severity: DiagnosticSeverity;
  title: string;
  description: string;
  /** How many elements fail the diagnostic */
  count: number;
  /** Failing positions aggregated on a 0.5° grid, for the world heatmap */
  points: { lat: number; lon: number; count: number }[];
}

export interface GlobalDiagnosticsResult {
  diagnostics: GlobalDiagnosticStat[];
  /** Elements scanned, excluding the route parts */
  scanned: number;
}

/** The "route in multiple sectors" diagnostic (issue #278) has a stable id already */
export const MULTIPLE_SECTORS_GROUP = {
  id: "duplicate:parents",
  title: "Route in multiple sectors",
  description:
    "The same route is referenced by several sectors. A route should only belong to one sector (issue #278).",
} as const;

/** Per-place diagnostics can carry per-element ids (one per grade-range violation or duplicated
 * route part name): the world scan groups them into stable categories (issue #468) */
export function globalDiagnosticGroup(diag: TagDiagnostic): { id: string; title: string; description: string } {
  if (diag.id.startsWith("grade-range:")) {
    return {
      id: "grade-range",
      title: "Route outside its sector's grade range",
      description: "A child route is graded below the :min or above the :max tag of its sector (issue #467).",
    };
  }
  if (diag.id.startsWith("duplicate:route-parts:")) {
    return {
      id: "duplicate:route-parts",
      title: "Route bottom and top both referenced",
      description: "Two points of the same route (bottom and top) are members of the same parent (issue #135).",
    };
  }
  return { id: diag.id, title: diag.title, description: diag.description };
}

export function getSubtreeDiagnosticStatus(features: Record<string, DataJSON>): DiagnosticStatus {
  const elements = new Map(
    Object.entries(features)
      .filter((entry): entry is [string, OsmFeature] => entry[1].type !== "geographic")
      .map(([slug, feature]) => [slug, feature]),
  );
  const childrenByParent = new Map<string, OsmFeature[]>();
  const routeOccurrences = new Map<string, number>();

  for (const [slug, feature] of elements) {
    const parentSlug = getParentSlug(slug) ?? "";
    const children = childrenByParent.get(parentSlug) ?? [];
    children.push(feature);
    childrenByParent.set(parentSlug, children);
    if (featureToTypeOSM(feature) !== "route") continue;
    const key = `${feature.type}-${feature.id}`;
    routeOccurrences.set(key, (routeOccurrences.get(key) ?? 0) + 1);
  }

  let status: DiagnosticStatus = "clean";
  for (const [slug, feature] of elements) {
    const diagnostics = getFeatureDiagnostics(feature, childrenByParent.get(slug));
    if (diagnostics.some((diagnostic) => diagnostic.severity === "error")) return "error";
    if (diagnostics.length > 0) status = "warning";
    if (featureToTypeOSM(feature) === "route" && (routeOccurrences.get(`${feature.type}-${feature.id}`) ?? 0) > 1) {
      status = "warning";
    }
  }
  return status;
}

export function collectLoadedOsmNodes(root: DataTree, rootSlug: string): Map<string, OsmFeature> {
  const map = new Map<string, OsmFeature>();
  const visit = (node: DataTree, nodeSlug: string) => {
    if (node.feature.type !== "geographic") map.set(nodeSlug, node.feature);
    for (const [childSlug, child] of Object.entries(node.children ?? {})) visit(child, childSlug);
  };
  visit(root, rootSlug);
  return map;
}

/**
 * Merges the subtree elements of the database dataset and the reactive tree, so the diagnostics
 * also see the elements with pending edits (issue #177)
 */
export function mergeSubtreeElements(
  root: DataTree,
  rootSlug: string,
  dbElements: Record<string, DataJSON>,
  getReactiveNode: (slug: string) => DataTree | undefined,
): Map<string, OsmFeature> {
  const merged = new Map<string, OsmFeature>();
  for (const [entrySlug, data] of Object.entries(dbElements)) {
    if (data.type !== "geographic") merged.set(entrySlug, data);
  }
  for (const [entrySlug, feature] of collectLoadedOsmNodes(root, rootSlug)) merged.set(entrySlug, feature);
  return merged;
}

export function collectSubtreeDiagnostics(
  root: DataTree,
  rootSlug: string,
  dbElements: Record<string, DataJSON>,
  getReactiveNode: (slug: string) => DataTree | undefined,
  wayContext?: WayDiagnosticsContext,
): DiagnosticEntry[] {
  const merged = mergeSubtreeElements(root, rootSlug, dbElements, getReactiveNode);

  const effectiveBySlug = new Map<string, OsmFeature>();
  // Routes that are members of several sectors of the subtree (issue #278): the same OSM element
  // appears in the tree more than once, under different parents
  const parentName = (parentSlug: string): string => {
    const feature = getReactiveNode(parentSlug)?.feature ?? merged.get(parentSlug);
    return (feature ? getName(feature) : undefined) || (parentSlug.split("/").pop() ?? parentSlug);
  };
  const effectiveFeature = (entrySlug: string): OsmFeature => {
    const reactiveFeature = getReactiveNode(entrySlug)?.feature;
    return reactiveFeature && reactiveFeature.type !== "geographic" ? reactiveFeature : merged.get(entrySlug)!;
  };
  // Resolve each feature once: getReactiveNode walks the reactive tree on every call
  for (const entrySlug of merged.keys()) effectiveBySlug.set(entrySlug, effectiveFeature(entrySlug));

  const childrenByParent = new Map<string, OsmFeature[]>();
  for (const [entrySlug] of merged) {
    const slash = entrySlug.lastIndexOf("/");
    const parentSlug = slash === -1 ? "" : entrySlug.slice(0, slash);
    const effective = effectiveBySlug.get(entrySlug)!;
    const arr = childrenByParent.get(parentSlug) ?? [];
    arr.push(effective);
    childrenByParent.set(parentSlug, arr);
  }
  const occurrencesByIdentifier = new Map<string, { slug: string; parentSlug: string }[]>();
  for (const entrySlug of merged.keys()) {
    const feature = effectiveBySlug.get(entrySlug)!;
    if (featureToTypeOSM(feature) !== "route") continue;
    const slash = entrySlug.lastIndexOf("/");
    const occurrences = occurrencesByIdentifier.get(`${feature.type}-${feature.id}`) ?? [];
    occurrences.push({ slug: entrySlug, parentSlug: slash === -1 ? "" : entrySlug.slice(0, slash) });
    occurrencesByIdentifier.set(`${feature.type}-${feature.id}`, occurrences);
  }

  /**
   * Diagnostic for a route referenced by more than one sector (issue #278), with one fix per
   * other sector: keeping the route only there removes it from this occurrence's parent.
   */
  function multipleSectorsDiagnostic(occurrence: { slug: string; parentSlug: string }): TagDiagnostic | undefined {
    const feature = effectiveBySlug.get(occurrence.slug)!;
    const identifier = `${feature.type}-${feature.id}`;
    const otherParents = [
      ...new Set((occurrencesByIdentifier.get(identifier) ?? []).filter((o) => o.slug !== occurrence.slug).map((o) => o.parentSlug)),
    ];
    if (otherParents.length === 0) return undefined;
    return {
      id: "duplicate:parents",
      severity: "warning",
      title: "Route in multiple sectors",
      description: `This route is referenced by several sectors: ${otherParents.map(parentName).join(", ")}. A route should only belong to one sector.`,
      tags: [],
      fixes: otherParents.map((keepSlug) => ({
        label: `Keep only in ${parentName(keepSlug)}`,
        patch: { removeFromRelations: [occurrence.parentSlug] },
      })),
    };
  }

  const list: DiagnosticEntry[] = [];
  for (const [entrySlug] of merged) {
    const effective = effectiveBySlug.get(entrySlug)!;
    const slash = entrySlug.lastIndexOf("/");
    const parentSlug = slash === -1 ? undefined : entrySlug.slice(0, slash);
    const parent = parentSlug === undefined ? undefined : effectiveBySlug.get(parentSlug);
    let diagnostics = getFeatureDiagnostics(effective, childrenByParent.get(entrySlug), parent);
    // A bottom/top point that belongs to a route way gets its route-level tags from the way: the
    // missing:* diagnostics computed against the sector are misleading there (issue #665)
    if (wayContext?.routeWaysByNodeId.get(effective.id)?.length && featureToTypeOSM(effective) === "route") {
      diagnostics = diagnostics.filter((diagnostic) => !diagnostic.id.startsWith("missing:"));
    }
    if (wayContext && parent?.type === "relation" && parentSlug !== undefined) {
      const memberNode = routeWayMemberNodeDiagnostic(effective, parent, parentSlug, wayContext);
      if (memberNode) diagnostics.push(memberNode);
    }
    if (wayContext && effective.type === "way") {
      const gradeOnNode = wayGradeOnNodeDiagnostic(effective, wayContext);
      if (gradeOnNode) diagnostics.push(gradeOnNode);
    }
    const multipleSectors = multipleSectorsDiagnostic({
      slug: entrySlug,
      parentSlug: slash === -1 ? "" : entrySlug.slice(0, slash),
    });
    if (multipleSectors) diagnostics.push(multipleSectors);
    if (diagnostics.length > 0) list.push({ slug: entrySlug, feature: effective, diagnostics });
  }
  list.sort((a, b) => a.slug.localeCompare(b.slug));
  return list;
}
