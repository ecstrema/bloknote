<script lang="ts">
  import { dev } from "$app/env";
  import { resolve } from "$app/paths";
  import { Button } from "#components/ui/button/index.js";
  import { Input } from "#components/ui/input/index.js";
  import { Select } from "#components/ui/select/index.js";
  import { atproto, sameElementRef, type LocalTickEntry } from "#lib/data/network/atproto.svelte.js";
  import RouteRating from "#components/route-rating.svelte";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { dataClient } from "#lib/data/network/data-client.js";
  import { fetchLatestDataUpdate } from "#lib/data/network/data-update.js";
  import { missingTickGradeTags } from "#lib/data/parse/tick-grade.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { featureToType } from "#lib/data/parse/data.js";
  import { extractRouteStyle, getGrade, getGradeReference, getLength } from "@bloknote/osm-climbing";
  import { getLocalizedName } from "#lib/data/parse/localized-name.js";
  import { getParentSlug } from "#lib/helpers/slug.js";
  import type { Grade } from "#lib/types.js";
  import { ascentFromStyle, attemptStyleOf, type TickStyle } from "@bloknote/common";
  import { getFeature, getFeatureHistory, type Key, type OsmFeature, type Tags } from "osm-api";
  import { online } from "svelte/reactivity/window";
  import * as Popover from "#components/ui/popover/index.js";
  import TickOsmDialog from "#lib/components/tick-osm-dialog.svelte";
  import TickRouteEdit from "./tick-route-edit.svelte";
  import { matchesLogbookFilter, type LogbookFilter, type LogbookSortMode } from "./logbook-filter.js";
  import { displayLogbookGrade, inferredLogStyle } from "./logbook-grade.js";

  let {
    filter,
    onclear,
    sort = $bindable<LogbookSortMode>("places"),
  }: {
    filter?: LogbookFilter;
    onclear: () => void;
    sort?: LogbookSortMode;
  } = $props();

  const appState = getAppState();

  const sortModes: { value: LogbookSortMode; label: string }[] = [
    { value: "places", label: "Places" },
    { value: "recent", label: "Recent" },
    { value: "name", label: "Name" },
    { value: "grade", label: "Grade" },
    { value: "length", label: "Length" },
  ];

  /** Distinct color per ascent style (issue #775): the badge tint of the same heat gradient as the
   * charts (ASCENT_STYLE_COLORS in logbook-stats.ts) */
  const STYLE_BADGE_CLASSES: Record<TickStyle, string> = {
    onsight: "bg-yellow-500/15 text-yellow-700 dark:text-yellow-300",
    flash: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
    redpoint: "bg-red-500/15 text-red-700 dark:text-red-300",
    pinkpoint: "bg-pink-500/15 text-pink-700 dark:text-pink-300",
    attempt: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    "to top": "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    bailed: "bg-red-700/15 text-red-800 dark:text-red-300",
  };

  /** The ascent styles of the chip dropdown (issue #787): the same groups as the ascent-style selects */
  const ASCENT_STYLE_GROUPS: { group: string; styles: { value: TickStyle; label: string }[] }[] = [
    {
      // @wc-context: Ascent style group: a successful climb (a send)
      group: "Send",
      styles: [
        // @wc-context: Ascent style group: a successful climb (a send)
        { value: "redpoint", label: "Redpoint" },
        // @wc-context: Ascent style group: a successful climb (a send)
        { value: "onsight", label: "Onsight" },
        // @wc-context: Ascent style group: a successful climb (a send)
        { value: "flash", label: "Flash" },
        // @wc-context: Ascent style group: a successful climb (a send)
        { value: "pinkpoint", label: "Pinkpoint" },
      ],
    },
    {
      // @wc-context: Ascent style group: an attempt that may not have reached the top
      group: "Attempt",
      styles: [
        // @wc-context: Ascent style group: an attempt that may not have reached the top
        { value: "attempt", label: "Attempt" },
        // @wc-context: Ascent style group: an attempt that may not have reached the top
        { value: "bailed", label: "Bailed" },
      ],
    },
  ];

  /** Label of the dropdown's no-style entry, kept out of the markup so it extracts on its own */
  const NO_STYLE_LABEL = "No style";

  /** The style currently set on a tick, for the badge class and the select value; the legacy
   * "hangdog" attempt style reads as the generic "attempt" (issue #772) */
  const styleOf = (tick: LocalTickEntry): TickStyle | undefined =>
    tick.sendStyle ??
    (tick.attemptStyle ? (attemptStyleOf(tick.attemptStyle) as TickStyle) : undefined);

  /** Ticks pointing at an OSM element: subject-less ticks (routes not on OSM yet) are excluded */
  const osmTicks = $derived(atproto.ticks.filter((t) => t.subject));

  /** Ticks and stars resolved against the local database: the route's slug, name, grade, style */
  interface ResolvedRef {
    slug?: string;
    name?: string;
    grade?: Grade;
    gradeRef?: number;
    style?: string;
    length?: number;
    /** Resolved feature type and tags, for the shared world-search criteria (issue #777) */
    type?: string;
    tags?: Record<string, string>;
    /** Checked against a ready local database and absent from it: no need to re-check for a slug */
    notInDataset?: boolean;
    /** The dataset version the absence was checked against: a newer dataset may contain the element */
    datasetVersion?: string;
    /**
     * The element was deleted from OSM: the name, grade and position come from the last visible
     * version in the element history, and the log may be re-linked to a recreated route (issue #494)
     */
    deleted?: boolean;
    /** Position of the last visible version, for finding the replacement nearby (issue #494) */
    latitude?: number;
    longitude?: number;
  }
  let resolved = $state<Record<string, ResolvedRef>>({});
  /** Bumped to re-run the resolution after a failed database lookup */
  let resolveAttempt = $state(0);

  /** Route candidates found again in the OSM data for subject-less ticks, by local tick id */
  let rematch = $state<
    Record<
      string,
      {
        /** The dataset version the candidates were matched against: a newer one re-runs the match */
        version?: string;
        candidates: { slug: string; name: string; grade?: string; feature: OsmFeature }[];
      }
    >
  >({});

  let busy = $state(false);
  let error = $state<string>();

  /** Live OSM fallback for elements missing from the local dataset (routes added after it was built) */
  async function resolveFromOsm(ref: string): Promise<ResolvedRef & { exists: boolean }> {
    const [type, id] = ref.split("-");
    try {
      const [feature] = await getFeature(type as "node" | "way" | "relation", Number(id));
      const tags = feature?.tags ?? {};
      // Deleted elements come back with visible=false: they are gone from OSM, not missing from a
      // stale dataset. The element history still holds the last visible version: the log keeps its
      // name, grade and position, and can be re-linked to a recreated route (issue #494)
      if (feature && feature.visible === false) {
        const versions = await getFeatureHistory(type as "node" | "way" | "relation", Number(id));
        const last = versions.filter((v) => v.visible !== false).at(-1);
        const tags = last?.tags ?? feature.tags ?? {};
        return {
          name: tags.name,
          grade: getGrade(tags)?.v,
          gradeRef: getGradeReference(tags),
          style: extractRouteStyle(tags),
          length: getLength(tags),
          type: last || feature ? featureToType({ type: (last?.type ?? feature.type) as "node", tags } as OsmFeature) : undefined,
          tags,
          deleted: true,
          // Only nodes carry a position in the history: the rematch by distance only runs for them
          latitude: last?.type === "node" ? last.lat : undefined,
          longitude: last?.type === "node" ? last.lon : undefined,
          exists: false,
        };
      }
      return {
        name: tags.name,
        grade: getGrade(tags)?.v,
        gradeRef: getGradeReference(tags),
        style: extractRouteStyle(tags),
        length: getLength(tags),
        type: feature ? featureToType(feature) : undefined,
        tags,
        // Deleted elements come back with visible=false: they are gone from OSM, not missing
        // from a stale dataset
        exists: feature !== undefined && feature.visible !== false,
      };
    } catch {
      return { exists: false };
    }
  }

  $effect(() => {
    const refs = [
      ...new Set([
        ...osmTicks.map((t) => `${t.subject!.type}-${t.subject!.id}`),
        ...atproto.stars.map((s) => `${s.subject.type}-${s.subject.id}`),
      ]),
    ];
    void resolveAttempt;
    const ready = localDb.ready;
    const datasetVersion = localDb.dataVersion;
    // The logbook can be the first page of the session (the "Add to OSM" dialog stays on it, issue
    // #201): make sure the local database is opening (and downloading when it should), otherwise
    // no lookup would ever run and the ticks would sit outside of their places forever
    if (!ready && refs.length > 0) void dataClient.waitUntilLocalReady();
    const missing = refs.filter((ref) => {
      const entry = resolved[ref];
      if (entry === undefined) return true;
      // Entries whose absence was checked against an older dataset are re-checked after an update
      return ready && !entry.slug && (!entry.notInDataset || entry.datasetVersion !== datasetVersion);
    });
    if (missing.length === 0) return;
    let cancelled = false;
    // While the database is still opening the names are resolved live from the OSM API instead,
    // without a slug, then re-checked against the database once it becomes ready
    localDb
      .getByOsmRefs(ready ? missing : [])
      .then(async (entries) => {
        const next = { ...resolved };
        for (const ref of missing) {
          const entry = entries[ref];
          const tags = (entry?.data as OsmFeature | undefined)?.tags ?? {};
          if (tags.name) {
            next[ref] = {
              slug: entry?.slug,
              name: tags.name,
              grade: getGrade(tags)?.v,
              gradeRef: getGradeReference(tags),
              style: extractRouteStyle(tags),
              length: getLength(tags),
              type: entry ? featureToType(entry.data) : undefined,
              tags,
            };
          } else if (!cancelled) {
            // Locally created elements (not yet pushed to OSM) are resolved from memory: the
            // ticks list can place them under their parent right after the creation, without
            // waiting for the database mirror or the changeset push
            const local = dataClient.getLocalNodeByOsmRef(ref);
            if (local) {
              const tags = local.feature.tags ?? {};
              next[ref] = {
                slug: local.slug,
                name: tags.name,
                grade: getGrade(tags)?.v,
                gradeRef: getGradeReference(tags),
                style: extractRouteStyle(tags),
                length: getLength(tags),
                type: featureToType(local.feature),
                tags,
              };
            } else {
              // Offline there is no live OSM fallback: the absence is settled against the dataset
              // alone, without OSM requests that would all fail (issue #588)
              const fromOsm = online.current ? await resolveFromOsm(ref) : { exists: false };
              // The route still exists on OSM while a ready database does not hold it: the local
              // dataset can only be out of date, so the layout checks the published version and
              // offers the update
              if (fromOsm.exists && ready && localDb.ready) localDb.markUpstreamChanged();
              const { exists: _exists, ...resolvedFromOsm } = fromOsm;
              // The absence is only cached when the lookup really ran against a ready database:
              // a data update may have started since the effect ran (the lookup then returned
              // nothing at all), and the refreshed dataset may contain the element after all.
              // Reading the readiness now instead of reusing the effect-run value keeps the flag
              // off in that window, so the element is re-checked once the database is back.
              next[ref] =
                ready && localDb.ready
                  ? { ...resolvedFromOsm, notInDataset: true, datasetVersion: localDb.dataVersion }
                  : resolvedFromOsm;
            }
          }
        }
        // Merge instead of replacing: later effect runs may have resolved more refs while this
        // one was still waiting for the live OSM fallbacks
        if (!cancelled) resolved = { ...resolved, ...next };
      })
      .catch(() => {
        // Leave the refs unresolved and retry shortly: a failed lookup (database busy or
        // rebuilding) must not park the ticks outside of their places for the whole session
        if (cancelled || resolveAttempt >= 5) return;
        setTimeout(() => (resolveAttempt = resolveAttempt + 1), 3000);
      });
    return () => {
      cancelled = true;
    };
  });

  $effect(() => {
    // Re-check subject-less ticks against the OSM data: routes may have been added since (issue
    // #154). Entries remember the dataset version they were matched against, so a data update
    // re-runs the matching and routes added to the map since get merged automatically.
    const unmatched = atproto.ticks.filter((t) => !t.subject && t.name && t.localId);
    const version = localDb.ready ? localDb.dataVersion : undefined;
    const toCheck = unmatched.filter((t) => {
      const entry = rematch[t.localId!];
      return entry === undefined || entry.version !== version;
    });
    if (toCheck.length === 0 || !localDb.ready) return;
    let cancelled = false;
    (async () => {
      for (let start = 0; start < toCheck.length; start += 20) {
        const batch = toCheck.slice(start, start + 20);
        const matches = await localDb.matchTicks(batch.map((t) => ({ name: t.name!, area: t.locationHint })));
        if (cancelled) return;
        for (const [index, entry] of batch.entries()) {
          const candidates = (matches[index] ?? []).map((m) => ({
            slug: m.slug,
            name: (m.data as OsmFeature).tags?.name ?? "Unnamed",
            grade: getGrade((m.data as OsmFeature).tags ?? {})?.v.v,
            feature: m.data as OsmFeature,
          }));
          // A single unambiguous match is the route the import could not find because it was not
          // on OSM yet: link it right away. Ambiguous matches go through the review banner.
          if (candidates.length === 1) {
            if (cancelled) return;
            // Linking writes to Atmosphere: it needs a configured session, otherwise a reload
            // whose session restore is still running would surface "Atmosphere is not
            // configured" as an error (issue #630). The candidate stays in the review banner
            // until the session is there.
            if (!atproto.configured) {
              rematch = { ...rematch, [entry.localId!]: { version, candidates } };
              continue;
            }
            await link(entry, candidates[0]!);
          } else {
            rematch = { ...rematch, [entry.localId!]: { version, candidates } };
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  $effect(() => {
    // Deleted elements (issue #494): a recreated route is usually a new node close to the old one.
    // A single route with the same name within 1 km is the replacement: the log is re-linked to it
    // right away. Ambiguous matches go through the same review banner as unrecognized imports,
    // while no match at all leaves the log on the old reference so a later rematch can still find it.
    const version = localDb.ready ? localDb.dataVersion : undefined;
    const deletedTicks = atproto.ticks.filter((t) => {
      if (!t.subject || !t.localId) return false;
      const info = resolved[`${t.subject.type}-${t.subject.id}`];
      return info?.deleted === true && info.latitude !== undefined && info.longitude !== undefined;
    });
    const toCheck = deletedTicks.filter((t) => {
      const entry = rematch[t.localId!];
      return entry === undefined || entry.version !== version;
    });
    if (toCheck.length === 0 || !localDb.ready) return;
    let cancelled = false;
    (async () => {
      for (const tick of toCheck) {
        if (cancelled) return;
        const info = resolved[`${tick.subject!.type}-${tick.subject!.id}`]!;
        const oldName = info.name?.trim().toLowerCase();
        const nearby = await localDb.getNearbyElements(info.latitude!, info.longitude!, 1000);
        if (cancelled) return;
        const sameName = nearby.filter((c) => c.name && c.name.trim().toLowerCase() === oldName);
        if (sameName.length === 1 && oldName) {
          // Single unambiguous replacement: relink the log to the new element
          const candidate = sameName[0]!;
          const entry = Object.values(await localDb.getByOsmRefs([`${candidate.type}-${candidate.id}`]))[0];
          if (cancelled) return;
          // Same session guard as the rematch below: relinking writes to Atmosphere (issue #630)
          if (entry && atproto.configured) {
            const feature = entry.data as OsmFeature;
            await link(tick, {
              slug: entry.slug,
              name: feature.tags?.name ?? candidate.name!,
              feature,
            });
          }
          continue;
        }
        if (sameName.length === 0) {
          // Remember that this dataset version holds no replacement: the log stays on the deleted
          // element, and a newer dataset (or a later recreation) re-runs the search
          rematch = { ...rematch, [tick.localId!]: { version, candidates: [] } };
          continue;
        }
        // Several candidates with the same name: fetch their slugs and features for the review banner
        const refs = sameName.map((c) => `${c.type}-${c.id}`);
        const entries = Object.values(await localDb.getByOsmRefs(refs));
        if (cancelled) return;
        rematch = {
          ...rematch,
          [tick.localId!]: {
            version,
            candidates: entries.map((e) => ({
              slug: e.slug,
              name: (e.data as OsmFeature).tags?.name ?? "Unnamed",
              grade: getGrade((e.data as OsmFeature).tags ?? {})?.v.v,
              feature: e.data as OsmFeature,
            })),
          },
        };
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  function labelFor(tick: LocalTickEntry): string {
    if (tick.subject) {
      return (
        tick.label ||
        resolved[`${tick.subject.type}-${tick.subject.id}`]?.name ||
        `${tick.subject.type}/${tick.subject.id}`
      );
    }
    return tick.name ?? "Unnamed route";
  }

  /** Grade reference used by the "Grade" sort: OSM data first, else the logbook grade string */
  function gradeRefFor(tick: LocalTickEntry): number {
    if (tick.subject) {
      return resolved[`${tick.subject.type}-${tick.subject.id}`]?.gradeRef ?? 0;
    }
    if (!tick.grade) return 0;
    return getGradeReference({ "climbing:grade": tick.grade } as Tags) ?? 0;
  }

  /** Length of a tick's route, resolved against the local database */
  function lengthFor(tick: LocalTickEntry): number | undefined {
    return tick.subject ? resolved[`${tick.subject.type}-${tick.subject.id}`]?.length : undefined;
  }

  const sortedTicks = $derived.by(() => {
    const ticks = [...atproto.ticks];
    switch (sort) {
      case "name":
        return ticks.sort((a, b) => labelFor(a).localeCompare(labelFor(b)));
      case "grade":
        return ticks.sort((a, b) => gradeRefFor(b) - gradeRefFor(a));
      case "length":
        // Longest first; ticks without a length sit at the end
        return ticks.sort((a, b) => (lengthFor(b) ?? -1) - (lengthFor(a) ?? -1));
      default:
        return ticks.sort((a, b) => (b.climbedAt ?? "").localeCompare(a.climbedAt ?? ""));
    }
  });
  const visibleTicks = $derived(
    sortedTicks.filter((tick) => {
      const info = tick.subject ? resolved[`${tick.subject.type}-${tick.subject.id}`] : undefined;
      const parsed = info?.grade ?? getGrade({ "climbing:grade": tick.grade } as Tags)?.v;
      return matchesLogbookFilter(
        tick,
        {
          grade: parsed ? displayLogbookGrade(parsed) : undefined,
          // Same style inference as the difficulty charts: ticks of unmatched routes are filtered
          // by the style their parsed grade implies (issue #413), assuming sport for route-family
          // grades (issue #779)
          style: info?.style ?? (parsed ? inferredLogStyle(parsed.scale) : undefined),
          gradeRef: info?.gradeRef ?? (parsed ? getGradeReference({ "climbing:grade": tick.grade } as Tags) : undefined),
          rated: tick.subject
            ? atproto.ratings.some((rating) => sameElementRef(rating.subject, tick.subject!))
            : false,
          name: info?.name ?? tick.name,
          // The shared world-search criteria (issue #777)
          type: info?.type,
          slug: info?.slug,
          tags: info?.tags,
          bookmarked: tick.subject
            ? atproto.stars.some((star) => sameElementRef(star.subject, tick.subject!))
            : false,
          commented: tick.subject
            ? atproto.comments.some((comment) => sameElementRef(comment.subject, tick.subject!))
            : false,
        },
        filter,
      );
    }),
  );

  /** Names of the places along the resolved slugs, for the "Places" tree */
  let placeNames = $state<Record<string, string>>({});

  /** A node of the "Places" tree: a place in the slug hierarchy with the ticks attached to it */
  interface PlaceNode {
    /** Full slug path; absent for the invisible root and the unlinked bucket */
    slug?: string;
    name: string;
    /**
     * Slugs of every place whose name composes this node's name: merged single-chain rows
     * concatenate several names, and all of them need their resolution (issue #669)
     */
    pathSlugs?: string[];
    /** Shown under the summary, explaining what the node groups (the unlinked bucket) */
    description?: string;
    /** Shows the "Update data" action under the description (the unlinked bucket) */
    unlinked?: boolean;
    children: PlaceNode[];
    ticks: LocalTickEntry[];
    total: number;
  }

  /**
   * Merges a chain of places that each hold a single child into one row, VS Code tree style
   * "a / b" (issue #626). The merged row navigates to the deepest place. Places with ticks and
   * the root/buckets are never merged away.
   */
  function mergeSingles(node: PlaceNode): PlaceNode {
    let current = node;
    while (current.slug && current.ticks.length === 0 && current.children.length === 1 && current.children[0]!.slug) {
      const child = current.children[0]!;
      const currentSlug = current.slug;
      const childSlug = child.slug;
      current = {
        ...child,
        name: `${current.name} / ${child.name}`,
        pathSlugs: [...(current.pathSlugs ?? [currentSlug!]), ...(child.pathSlugs ?? [childSlug!])],
      };
    }
    return { ...current, children: current.children.map(mergeSingles) };
  }

  /** Groups the ticks under the places of their slug hierarchy (default "Places" mode) */
  const placeTree = $derived.by(() => {
    if (sort !== "places") return undefined;
    const root: PlaceNode = { name: "", children: [], ticks: [], total: 0 };
    // The hierarchy starts at the world root, so every placed route can be navigated to from the
    // top of the tree (issue #389)
    const worldNode: PlaceNode = { slug: "", name: "World", children: [], ticks: [], total: 0 };
    root.children.push(worldNode);
    const nodes = new Map<string, PlaceNode>([["", worldNode]]);
    const ensure = (slug: string): PlaceNode => {
      const existing = nodes.get(slug);
      if (existing) return existing;
      // Locally created elements are only mirrored in memory until their changeset is pushed,
      // and their slug holds a random id: without this the tree would show that id (issue #202)
      const local = dataClient.getLocalNodeBySlug(slug);
      const node: PlaceNode = {
        slug,
        name:
          placeNames[slug] ??
          (local ? getLocalizedName(local.feature) : undefined) ??
          slug.split("/").at(-1)!.replaceAll("-", " "),
        children: [],
        ticks: [],
        total: 0,
      };
      nodes.set(slug, node);
      ensure(slug.includes("/") ? slug.slice(0, slug.lastIndexOf("/")) : "").children.push(node);
      return node;
    };
    // Ticks without a place in the tree, split by why (issue #412): subject-less ticks are not
    // on OSM at all yet (issue #154), while ticks with a subject exist on OSM but are missing
    // from the local dataset snapshot (e.g. routes added to the map after it was built). The
    // tick rows themselves offer the per-log actions (OSM link vs "Add to OSM").
    const buckets = new Map<string, PlaceNode>();
    const bucket = (name: string, description: string, unlinked: boolean): PlaceNode => {
      let node = buckets.get(name);
      if (!node) {
        node = { name, description, unlinked, children: [], ticks: [], total: 0 };
        buckets.set(name, node);
        root.children.push(node);
      }
      return node;
    };
    for (const tick of visibleTicks) {
      const info = tick.subject ? resolved[`${tick.subject.type}-${tick.subject.id}`] : undefined;
      if (info?.slug) {
        // Ticks hang under the place holding their route, not under the route itself: otherwise
        // every tick is its own parent and ticks of the same crag are not grouped (issue #202)
        ensure(getParentSlug(info.slug) ?? "").ticks.push(tick);
        continue;
      }
      if (tick.subject) {
        const info = resolved[`${tick.subject.type}-${tick.subject.id}`];
        if (info?.deleted) {
          bucket(
            "Deleted from the map",
            "The route was deleted from the map. The log keeps its last known name and grade, and is re-linked automatically when the route is recreated nearby.",
            false,
          ).ticks.push(tick);
        } else {
          bucket(
            "Missing from local data",
            "Added to your logbook, but referencing map data that is not in your downloaded dataset yet. The data is fully refreshed every few days — come back then to see it placed in the hierarchy.",
            // A data update only helps when the downloaded dataset is actually stale, i.e. a route
            // of the logbook was found upstream but is absent from the local snapshot
            localDb.upstreamChanged,
          ).ticks.push(tick);
        }
      } else {
        bucket(
          "Not on the map yet",
          "These routes are not on the map yet. You can add them with the \"Add to the map\" button on each log.",
          false,
        ).ticks.push(tick);
      }
    }
    const order = (node: PlaceNode): number => {
      // The world root always comes first, the unlinked bucket after every place
      node.children.sort((a, b) => (a.slug === "" ? -1 : b.slug === "" ? 1 : a.name.localeCompare(b.name)));
      node.total = node.ticks.length + node.children.reduce((sum, child) => sum + order(child), 0);
      return node.total;
    };
    order(root);
    // Single-child chains collapse into one "a / b" row (issue #626)
    return mergeSingles(root);
  });

  $effect(() => {
    if (sort !== "places" || !localDb.ready) return;
    const slugs = new Set<string>();
    const walk = (node: PlaceNode) => {
      // A merged row composes several place names: every slug along its chain needs its
      // resolution, not only the deepest one (issue #669)
      for (const slug of node.pathSlugs ?? []) {
        if (placeNames[slug] === undefined) slugs.add(slug);
      }
      if (node.slug && placeNames[node.slug] === undefined) slugs.add(node.slug);
      node.children.forEach(walk);
    };
    walk(placeTree!);
    if (slugs.size === 0) return;
    Promise.all(
      [...slugs].map(async (slug) => {
        const node = await localDb.getNode(slug);
        if (node) return [slug, getLocalizedName(node)] as const;
        // Locally created elements are only mirrored in memory until their changeset is pushed
        const local = dataClient.getLocalNodeBySlug(slug)?.feature;
        return [slug, local ? getLocalizedName(local) : undefined] as const;
      }),
    ).then((entries) => {
      // Unresolved slugs are left out (the element may reach the database later), and the merge
      // keeps the resolutions of later effect runs that raced with this one
      placeNames = {
        ...placeNames,
        ...Object.fromEntries(entries.filter((entry): entry is [string, string] => entry[1] !== undefined)),
      };
    });
  });

  /** Inline edits are pushed to the PDS after a short delay, so typing stays smooth */
  const SAVE_DELAY_MS = 2500;
  const saveTimers: Record<string, ReturnType<typeof setTimeout>> = {};
  let saving = $state<Record<string, boolean>>({});
  /** Local id of the log whose comment field is expanded to its own row (issue #511) */
  let commentExpanded = $state<string>();

  function scheduleSave(tick: LocalTickEntry) {
    const id = tick.localId!;
    clearTimeout(saveTimers[id]);
    saving = { ...saving, [id]: true };
    saveTimers[id] = setTimeout(() => {
      delete saveTimers[id];
      atproto
        .pushTick(tick)
        .catch((err) => (error = err instanceof Error ? err.message : "Could not save the log."))
        .finally(() => {
          saving = { ...saving, [id]: false };
        });
    }, SAVE_DELAY_MS);
  }

  /** Sets the style of a tick; an empty value removes the style (ticks do not need one, issue #274) */
  function setStyle(tick: LocalTickEntry, style: TickStyle | "") {
    delete tick.sendStyle;
    delete tick.attemptStyle;
    delete tick.hangs;
    delete tick.outcome;
    if (style) Object.assign(tick, ascentFromStyle(style));
    scheduleSave(tick);
  }

  /** Sets the date of a tick; an empty value removes it, like the date picker's reset (issue #625) */
  function setDate(tick: LocalTickEntry, value: string) {
    if (value) tick.climbedAt = new Date(`${value}T12:00:00Z`).toISOString();
    else delete tick.climbedAt;
    scheduleSave(tick);
  }

  function setComment(tick: LocalTickEntry, value: string) {
    const trimmed = value.trim();
    if (trimmed) tick.comment = trimmed;
    else delete tick.comment;
    scheduleSave(tick);
  }

  async function onDelete(tick: LocalTickEntry) {
    clearTimeout(saveTimers[tick.localId!]);
    busy = true;
    error = undefined;
    try {
      await atproto.deleteTick(tick);
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not delete the log.";
    } finally {
      busy = false;
    }
  }

  /**
   * Route info that merged ticks could contribute to OSM, by local tick id: the grade from the
   * logbook when the route the tick merged with does not have one. Surfaced in a banner asking
   * whether to contribute it as a pending OSM change.
   */
  let contributions = $state<
    Record<string, { slug: string; feature: OsmFeature; tags: { key: Key; value: string }[] }>
  >({});
  let contributing = $state(false);

  /** Links a subject-less tick to a route found in the map data: the merge the import could not do */
  async function link(tick: LocalTickEntry, candidate: { slug: string; name: string; feature: OsmFeature }) {
    error = undefined;
    try {
      await atproto.linkTick(tick, { type: candidate.feature.type, id: candidate.feature.id }, candidate.name);
      const { [tick.localId!]: _removed, ...rest } = rematch;
      rematch = rest;
      // The tick may carry route info the OSM route is missing: ask the user to contribute it
      const tags = missingTickGradeTags(tick.grade, candidate.feature.tags ?? {}, tick.routeScale ?? tick.boulderScale);
      if (tags.length > 0) {
        contributions = {
          ...contributions,
          [tick.localId!]: { slug: candidate.slug, feature: candidate.feature, tags },
        };
      }
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not link the log.";
    }
  }

  /** The merged ticks whose route is missing the grade the logbook states, for the banner */
  const contributionList = $derived(
    Object.entries(contributions)
      .map(([localId, entry]) => ({ localId, ...entry, tick: atproto.ticks.find((t) => t.localId === localId) }))
      .filter((entry) => entry.tick !== undefined),
  );

  /** Records the missing grades of merged routes as pending OSM changes, ready to review and push */
  async function contributeGrades() {
    contributing = true;
    error = undefined;
    try {
      for (const { localId, slug, feature, tags } of contributionList) {
        // Refetch the route to base the pending change on its current state, not on the version
        // the tick was matched against
        const before = ((await localDb.getElements([slug]))[slug] as OsmFeature | undefined) ?? feature;
        const after: OsmFeature = {
          ...$state.snapshot(before),
          tags: { ...before.tags, ...Object.fromEntries(tags.map((t) => [t.key, t.value])) },
        };
        appState.osmUser.markAsDirty($state.snapshot(before), slug, after);
        const { [localId]: _removed, ...rest } = contributions;
        contributions = rest;
      }
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not record the pending changes.";
    } finally {
      contributing = false;
    }
  }

  function dismissContributions() {
    contributions = {};
  }

  async function onLink(tick: LocalTickEntry, slug: string) {
    const candidate = rematch[tick.localId!]?.candidates.find((c) => c.slug === slug);
    if (!candidate) return;
    busy = true;
    try {
      await link(tick, candidate);
    } finally {
      busy = false;
    }
  }

  /** The tick currently going through the "Add to OSM" dialog, shown over the ticks list (issue #201) */
  let addOsmTick = $state<LocalTickEntry | undefined>();

  /**
   * Unrecognized ticks for which the downloaded data now holds possible matches (issue #398):
   * surfaced in a banner at the top asking the user to review and confirm them.
   */
  const rematchFound = $derived(
    Object.entries(rematch)
      .filter(([, found]) => found.candidates.length > 0)
      .map(([id]) => atproto.ticks.find((t) => t.localId === id))
      .filter((tick): tick is LocalTickEntry => tick !== undefined),
  );
  let reviewing = $state(false);

  let updatingData = $state(false);
  /** Outcome of the "Update data" action of the unlinked bucket, shown next to it */
  let dataNote = $state<string>();

  /** The published dataset version once checked: updating only makes sense when it differs from the local one (issue #587) */
  let publishedVersion = $state<string>();
  $effect(() => {
    if (!localDb.upstreamChanged) return;
    void fetchLatestDataUpdate().then((update) => {
      if (update) publishedVersion = update.version;
    });
  });
  /** A newer dataset is actually published: otherwise updating would redownload the same data */
  const canUpdateData = $derived(publishedVersion !== undefined && publishedVersion !== localDb.dataVersion);

  /**
   * Re-downloads the dataset from the unlinked bucket: the refreshed data places the ticks that
   * were missing from the local snapshot and re-runs the matching of subject-less ones.
   */
  async function updateLocalData() {
    updatingData = true;
    dataNote = undefined;
    try {
      const update = await fetchLatestDataUpdate();
      if (!update) {
        dataNote = "Could not check for updates: you appear to be offline.";
        return;
      }
      if (update.version === localDb.dataVersion) {
        dataNote =
          "Your data is already the latest published one. Routes added to the map after it was built appear with the next data update.";
        return;
      }
      await localDb.refresh(update.version, update.bytes);
    } catch (err) {
      dataNote = err instanceof Error ? err.message : "Could not update the data.";
    } finally {
      updatingData = false;
    }
  }
</script>

<section class="flex flex-col gap-3 rounded-md border p-3.5" aria-label="Your logs">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h2 class="text-sm font-semibold">
      Your logs ({visibleTicks.length}{filter ? ` of ${sortedTicks.length}` : ""})
    </h2>
    <div class="flex items-center gap-2">
      <Select aria-label="Sort logs" class="w-auto" bind:value={sort}>
        {#each sortModes as mode (mode.value)}
          <option value={mode.value}>{mode.label}</option>
        {/each}
      </Select>
    </div>
  </div>

  {#if error}
    <p class="text-xs text-destructive">{error}</p>
  {/if}

  {#if rematchFound.length > 0 && !reviewing}
    <div
      class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs"
    >
      <span>
        Possible matches found in the map data for {rematchFound.length} unmatched
        {rematchFound.length === 1 ? "log" : "logs"}.
      </span>
      <Button size="xs" variant="outline" onclick={() => (reviewing = true)}>Review</Button>
    </div>
  {:else if reviewing && rematchFound.length > 0}
    <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
      <span class="text-muted-foreground">
        Pick the right route for each log below — changing the route links the log to it.
      </span>
      <Button size="xs" variant="outline" onclick={() => (reviewing = false)}>Done</Button>
    </div>
  {/if}

  {#if contributionList.length > 0}
    <div
      class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs"
    >
      <span>
        {contributionList.length} merged {contributionList.length === 1 ? "log has" : "logs have"} a grade that
        {contributionList.length === 1 ? "its" : "their"} route is missing. Contribute
        {contributionList.length === 1 ? "it" : "them"} as pending changes you can review and push?
      </span>
      <div class="flex items-center gap-2">
        <Button size="xs" variant="outline" onclick={dismissContributions}>Dismiss</Button>
        <Button size="xs" disabled={contributing} onclick={contributeGrades}>
          <span aria-hidden="true" class="icon-[lucide--upload] shrink-0 size-3.5"></span>
          {contributing ? "Recording..." : "Contribute"}
        </Button>
      </div>
    </div>
  {/if}

  {#snippet tickRow(tick: LocalTickEntry)}
    {@const linked = rematch[tick.localId!]?.candidates ?? []}
    {@const info = tick.subject ? resolved[`${tick.subject.type}-${tick.subject.id}`] : undefined}
    {#snippet osmRelink()}
      <!-- Shown twice (no subject, or the subject missing from the map data): a snippet keeps the
           classes in one place -->
      <div class="flex flex-wrap items-center gap-2 text-xs">
        <span class="text-muted-foreground">Found on the map:</span>
        <Select
          aria-label="Matching route for {labelFor(tick)}"
          class="w-auto max-w-56"
          value={linked[0]!.slug}
          onchange={(e) => onLink(tick, (e.target as HTMLSelectElement).value)}
        >
          {#each linked as candidate (candidate.slug)}
            <option value={candidate.slug}>
              {candidate.name}{candidate.grade ? ` (${candidate.grade})` : ""}
            </option>
          {/each}
        </Select>
        <span class="text-muted-foreground">Changing the route links the log to it.</span>
      </div>
    {/snippet}
    <li class="flex flex-col gap-1 rounded border p-2 [content-visibility:auto] [contain-intrinsic-size:auto_4.5rem]">
      <div class="flex flex-wrap items-center gap-2">
        {#if tick.subject}
          {#if info?.slug}
            <a href={resolve("/world/[...slug]", { slug: info.slug })} class="font-medium underline underline-offset-2">
              {labelFor(tick)}
            </a>
          {:else}
            <span class="font-medium">{labelFor(tick)}</span>
            <a
              href={`https://www.openstreetmap.org/${tick.subject.type}/${tick.subject.id}`}
              target="_blank"
              rel="noreferrer"
              class="inline-flex items-center rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              title="Open in OSM"
              aria-label="Open {labelFor(tick)} in OSM"
            >
              <span aria-hidden="true" class="icon-[lucide--external-link] size-3.5"></span>
            </a>
          {/if}
        {:else}
          <span class="font-medium">{labelFor(tick)}</span>
        {/if}
        {#if info?.slug}
          <TickRouteEdit
            slug={info.slug}
            name={labelFor(tick)}
            grade={info.grade}
            style={info.style}
            length={info.length}
            gradeHint={tick.grade}
            subject={tick.subject as { type: "node" | "way" | "relation"; id: number } | undefined}
          />
          <!-- Star rating of the route, right from the log row (issue #512) -->
          {#if atproto.configured && tick.subject}
            <RouteRating
              feature={{ type: tick.subject.type, id: tick.subject.id, tags: { name: labelFor(tick) } } as unknown as OsmFeature}
            />
          {/if}
        {:else if tick.grade}
          <span class="text-xs text-muted-foreground">{tick.grade}</span>
        {/if}
        <span class="ms-auto flex flex-wrap items-center gap-2">
          {#if saving[tick.localId!]}
            <span class="text-[11px] text-muted-foreground">Saving…</span>
          {:else if !tick.uri}
            <span class="rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground">Pending sync</span>
          {/if}
          <!-- Clickable style chip with a custom dropdown, like the other style pickers (issue #787):
               the chip carries the style badge tint, the dropdown lists the styles with a check mark -->
          <Popover.Root>
            <!-- @wc-context: Climbing styles (sport, trad, boulder, ...) picked for a filter or a tick -->
            <Popover.Trigger
              class={`cursor-pointer rounded-sm px-1.5 py-0.5 text-[11px] font-medium capitalize ${styleOf(tick) ? STYLE_BADGE_CLASSES[styleOf(tick)!] : "bg-muted hover:bg-accent"}`}
              aria-label="Ascent style of {labelFor(tick)}"
            >
              {styleOf(tick) ?? "Style"}
            </Popover.Trigger>
            <Popover.Content class="w-auto p-2" align="start">
              <div
                class="flex max-h-60 min-w-28 flex-col gap-0.5 overflow-y-auto"
                role="listbox"
                aria-label="Ascent styles"
              >
                <Button
                  variant={!styleOf(tick) ? "secondary" : "ghost"}
                  size="sm"
                  class="w-full justify-between px-2 font-normal"
                  role="option"
                  aria-selected={!styleOf(tick)}
                  onclick={() => setStyle(tick, "")}
                >
                  {NO_STYLE_LABEL}
                  {#if !styleOf(tick)}
                    <span class="icon-[lucide--check] shrink-0 size-3.5 text-muted-foreground"></span>
                  {/if}
                </Button>
                {#each ASCENT_STYLE_GROUPS as group (group.group)}
                  <p class="mt-1 px-2 text-[11px] font-semibold uppercase text-muted-foreground">{group.group}</p>
                  {#each group.styles as ascentStyle (ascentStyle.value)}
                    <Button
                      variant={styleOf(tick) === ascentStyle.value ? "secondary" : "ghost"}
                      size="sm"
                      class="w-full justify-between px-2 font-normal"
                      role="option"
                      aria-selected={styleOf(tick) === ascentStyle.value}
                      onclick={() => setStyle(tick, ascentStyle.value)}
                    >
                      {ascentStyle.label}
                      {#if styleOf(tick) === ascentStyle.value}
                        <span class="icon-[lucide--check] shrink-0 size-3.5 text-muted-foreground"></span>
                      {/if}
                    </Button>
                  {/each}
                {/each}
              </div>
            </Popover.Content>
          </Popover.Root>
          <span class="relative inline-flex items-center">
            <Input
              type="date"
              class={`w-auto text-xs ${tick.climbedAt ? "" : "text-transparent"}`}
              value={tick.climbedAt?.slice(0, 10) ?? ""}
              aria-label="Ascent date of {labelFor(tick)}"
              onchange={(e) => setDate(tick, (e.target as HTMLInputElement).value)}
            />
            <!-- Placeholder for the dateless logs (issue #628): the native date input shows an
                 opaque format hint, so the input text is hidden and the placeholder overlays it -->
            {#if !tick.climbedAt}
              <span
                class="pointer-events-none absolute inset-y-0 start-2.5 flex items-center text-xs text-muted-foreground"
                aria-hidden="true"
              >
                No date
              </span>
            {/if}
          </span>
        </span>
        <!-- Compact comment (issue #511): a small field on the log's row, expanding to its own
             full-width row when clicked (focused) -->
        <Input
          class={commentExpanded === tick.localId ? "w-full text-xs" : "min-w-16 w-auto flex-1 text-xs"}
          value={tick.comment ?? ""}
          placeholder="Comment"
          aria-label="Comment on {labelFor(tick)}"
          onfocus={(e) => {
            commentExpanded = tick.localId!;
            // Clicking inside the comment places the caret at the click point: it jumps to the end
            // instead, so appending to an existing comment does not start in the middle (issue #672)
            const input = e.target as HTMLInputElement;
            input.setSelectionRange(input.value.length, input.value.length);
          }}
          onblur={() => (commentExpanded = undefined)}
          oninput={(e) => setComment(tick, (e.target as HTMLInputElement).value)}
        />
        <!-- Destructive action last, after the comment it must not be confused with (issue #672) -->
        <Button
          size="icon-xs"
          variant="ghost"
          title="Delete log"
          aria-label="Delete log"
          disabled={busy}
          onclick={() => onDelete(tick)}
        >
          <span aria-hidden="true" class="icon-[lucide--trash-2] size-3.5"></span>
        </Button>
      </div>

      {#if !tick.subject}
        <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>Not on the map{tick.locationHint?.length ? ` · ${tick.locationHint.join(" > ")}` : ""}</span>
          {#if linked.length === 0}
            <Button size="xs" variant="outline" onclick={() => (addOsmTick = tick)}>
              <span class="icon-[lucide--map-pin-plus] shrink-0 size-4"></span>
              Add to the map
            </Button>
          {/if}
        </div>
        {#if linked.length > 0}
          {@render osmRelink()}
        {/if}
      {:else if !info?.slug}
        {#if info?.deleted}
          <p class="text-xs text-muted-foreground">
            Deleted from the map — the log keeps its last known name and grade, and its reference so it
            can be re-linked if the route is recreated.
          </p>
        {:else}
          <p class="text-xs text-muted-foreground">
            Missing from your downloaded map data: updating your data will place this log under its crag.
          </p>
        {/if}
        {#if linked.length > 0}
          {@render osmRelink()}
        {/if}
      {/if}
    </li>
  {/snippet}

  {#snippet placeNode(node: PlaceNode)}
    <li class="[content-visibility:auto] [contain-intrinsic-size:auto_2rem]">
      <details open>
        <summary class="cursor-pointer select-none text-xs font-medium text-muted-foreground">
          {#if node.slug !== undefined}
            <!-- The place name navigates to the place page (issue #389); the rest of the summary toggles -->
            <a
              href={resolve("/world/[...slug]", { slug: node.slug })}
              class="font-medium text-foreground underline-offset-2 hover:underline"
              onclick={(e) => e.stopPropagation()}
            >
              {node.name}
            </a>
          {:else}
            {node.name}
          {/if}
          ({node.total})
        </summary>
        {#if node.description || node.unlinked}
          <div class="flex flex-col gap-1 ps-1 text-[11px] text-muted-foreground">
            {#if node.description}
              <p class="pt-1">{node.description}</p>
            {/if}
            {#if node.unlinked}
              {#if dev}
                <span>
                  Dev mode: regenerate the local data with <code>bun run build:climbing-data</code>, then update here.
                </span>
              {/if}
              {#if canUpdateData}
                <div class="flex flex-wrap items-center gap-2">
                  <Button size="xs" variant="outline" disabled={updatingData} onclick={updateLocalData}>
                    <span
                      class="icon-[lucide--refresh-cw] shrink-0 size-3.5"
                      class:animate-spin={updatingData}
                      aria-hidden="true"
                    ></span>
                    {updatingData ? "Updating…" : "Update data"}
                  </Button>
                  {#if dataNote}
                    <span>{dataNote}</span>
                  {/if}
                </div>
              {/if}
            {/if}
          </div>
        {/if}
        <ul class="ms-2.5 flex flex-col gap-1 border-s ps-1 pt-1">
          {#each node.children as child (child.slug ?? child.name)}
            {@render placeNode(child)}
          {/each}
          {#each node.ticks as tick (tick.localId)}
            {@render tickRow(tick)}
          {/each}
        </ul>
      </details>
    </li>
  {/snippet}

  {#if visibleTicks.length === 0}
    <p class="text-xs text-muted-foreground">
      {filter
        ? "No logs match this chart filter."
        : "No logs yet. Log them on a route page, or import a logbook above."}
    </p>
  {:else if reviewing && rematchFound.length > 0}
    <ul class="flex flex-col gap-2 text-sm">
      {#each rematchFound as tick (tick.localId)}
        {@render tickRow(tick)}
      {/each}
    </ul>
  {:else if sort === "places"}
    <ul class="flex flex-col gap-1 text-sm">
      {#each placeTree!.children as node (node.slug ?? node.name)}
        {@render placeNode(node)}
      {/each}
    </ul>
  {:else}
    <ul class="flex flex-col gap-2 text-sm">
      {#each visibleTicks as tick (tick.localId)}
        {@render tickRow(tick)}
      {/each}
    </ul>
  {/if}
</section>

{#if addOsmTick}
  <TickOsmDialog tick={addOsmTick} onClose={() => (addOsmTick = undefined)} />
{/if}
