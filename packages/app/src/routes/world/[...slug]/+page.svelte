<script lang="ts">
  import ComponentParseFailed from "./component-parse-failed.svelte";
  import GeographicPage from "./geographic-page.svelte";
  import AreaPage from "./area-page.svelte";
  import GymPage from "./gym-page.svelte";
  import RoutePage from "./route-page.svelte";
  import type { GeographicFolderElement } from "@bloknote/common";
  import type { DataTree } from "#lib/types.js";
  import { featureToType } from "#lib/data/parse/data.js";
  import type { OsmFeature } from "osm-api";
  import type { PageProps } from "./$types";
  import OsmMissingFeature from "#components/shell/osm-missing-feature.svelte";
  import { getStaticIdentifier } from "@bloknote/common";
  import { getAppState } from "#lib/data/app-state.js";
  import { afterNavigate, goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { building } from "$app/env";
  import { page } from "$app/state";
  import { untrack } from "svelte";
  import MapAddDialog from "#lib/components/map-add-dialog.svelte";
  import DiagnosticsPanel from "#lib/components/diagnostics-panel.svelte";
  import { getFeatureDiagnostics, type DiagnosticStatus } from "#lib/data/parse/diagnostics.js";
  import { showToast } from "#lib/components/toasts.svelte.js";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import type { DataJSON } from "@bloknote/common";
  import { Button } from "#components/ui/button/index.js";
  import Loader from "#components/ui/loader.svelte";
  import { getFallbackCoordinates } from "#lib/data/route-location.js";
  import { getBrowserUrl } from "#lib/helpers/url.js";
  import { getItemUrl } from "#components/shell/sidebar/utils.js";
  import { resolvePlacementRegion } from "#lib/data/region-locator.svelte.js";
  import EditableName from "#components/editable/editable-name.svelte";
  import EditableTags from "#components/editable/editable-tags.svelte";
  import * as Tabs from "#components/ui/tabs/index.js";
  import { getLocalizedName } from "#lib/data/parse/localized-name.js";
  import { getCoordinates, getGrade, isProjectRoute } from "@bloknote/osm-climbing";
  import { isIceRoute, isTradRoute } from "@bloknote/osm-climbing";
  import TradCamIcon from "#components/trad-cam-icon.svelte";
  import ClimbingStyles from "#components/climbing-styles.svelte";
  import RouteRating from "#lib/components/route-rating.svelte";
  import EditableGrade from "#components/editable/editable-grade.svelte";
  import EditableLength from "#components/editable/editable-length.svelte";
  import EditablePitches from "#components/editable/editable-pitches.svelte";
  import BookmarkButton from "#components/bookmark-button.svelte";
  import TickButton from "#components/tick-button.svelte";
  import RssFeedButton from "#components/rss-feed-button.svelte";
  import ProdLinkButton from "#components/prod-link-button.svelte";
  import OsmData from "#components/osm-data.svelte";
  import { getNearbyDots } from "#lib/data/nearby-dots.js";
  import { dataClient } from "#lib/data/network/data-client.js";
  import { getParentSlug } from "#lib/helpers/slug.js";
  import { findRoutePartPairs, isRouteBottom, isRouteTop, routeCompanionsBySlug } from "#lib/data/parse/route-parts.js";
  import { moveCliffNode } from "#lib/data/cliffs.svelte.js";
  import {
    changeCliffWayKind,
    cliffWayEntry,
    cliffWayId,
    cliffWayKey,
    ensureCliffWayVersioned,
    fetchCliffWayGeometry,
    insertCliffWayPoint,
    isCliffWaySlug,
    moveCliffWayNode,
    splitCliffWayAtNode,
  } from "#lib/data/cliff-ways.svelte.js";
  import { setSelectedCliff } from "#lib/components/selected-cliff.svelte.js";
  import CliffParentPicker from "#lib/components/cliff-parent-picker.svelte";
  import CliffPage from "./cliff-page.svelte";
  import { moveWayNode } from "#lib/data/route-ways.svelte.js";
  import type { OsmNode } from "osm-api";
  import AreaKindPicker from "./area-kind-picker.svelte";

  type PageTab = "overview" | "activity" | "map" | "osm" | "diagnostics";
  function parseTab(value: string | null): PageTab | undefined {
    if (value === "pulse") return "osm";
    return value === "overview" || value === "activity" || value === "map" || value === "osm" || value === "diagnostics"
      ? value
      : undefined;
  }

  let { params, data }: PageProps = $props();

  const slug = $derived(params.slug);
  // The layout resolves the slug from the `?id=` param, which can differ from the URL
  // path (e.g. a route opened from its crag): the page item lives at that slug.
  const resolvedSlug = $derived(data.slug);

  const appState = getAppState();

  let queriedItem = $state<{ item: DataTree<OsmFeature>; slug: string }>();
  let lastQueryId: string | null | undefined;
  $effect(() => {
    // Shallow gotos don't update `page.url`, so read the browser URL (issue #212)
    const id = getBrowserUrl().searchParams.get("id");
    // The tree walk must not subscribe this effect to every node
    const found = untrack(() => {
      if (!id || isCliffWaySlug(id)) return undefined;
      const feature = appState.currentNode.current.feature;
      if (feature.type !== "geographic" && `${feature.type}-${feature.id}` === id) return undefined;
      return appState.findOsmItemById(id);
    });
    if (found) {
      queriedItem = found;
    } else if (id && isCliffWaySlug(id)) {
      // A cliff way page (issue #798): the way lives outside of the data tree, so it resolves from
      // the working copies, fetching it from the OSM API for deep links. Registering a copy
      // re-runs this effect and resolves the page.
      const entry = cliffWayEntry(id);
      if (entry) {
        queriedItem = { item: { feature: entry.way } as DataTree<OsmFeature>, slug: id };
        setSelectedCliff(id);
      } else {
        queriedItem = undefined;
        const wayId = cliffWayId(id);
        if (wayId !== undefined && wayId > 0) {
          void fetchCliffWayGeometry(wayId).then((fetched) => {
            if (!fetched || getBrowserUrl().searchParams.get("id") !== id) return;
            // The registered copy follows the kind of the fetched way (cliff vs boulder)
            const key = cliffWayKey(fetched.way);
            setSelectedCliff(key);
            queriedItem = { item: { feature: fetched.way } as DataTree<OsmFeature>, slug: key };
          });
        }
      }
    } else if (id !== lastQueryId) {
      queriedItem = undefined;
    }
    lastQueryId = id;
  });
  let item = $derived(queriedItem?.item ?? appState.currentNode.current);
  const itemSlug = $derived(queriedItem?.slug ?? resolvedSlug);
  const itemType = $derived(featureToType(item.feature));

  let activeTab = $state<PageTab>(
    building ? "overview" : (parseTab(getBrowserUrl().searchParams.get("tab")) ?? "overview"),
  );
  const effectiveTab = $derived<PageTab>(activeTab);

  function onTabChange(value: string) {
    const next = parseTab(value) ?? "overview";
    activeTab = next;
    // Shallow gotos don't update `page.url`, so build from the browser URL (issue #212)
    const url = new URL(getBrowserUrl().href);
    if (next === "overview") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    void goto(url, { state: page.state, shallow: true, replace: true });
  }

  // Shared links carry the OSM id so the item can be found if its path changes.
  // Not an effect: a shallow goto would re-trigger it. IMPORTANT: reconcile against the
  // browser URL (`getBrowserUrl()`, i.e. `page.shallow.url`), not `page.url`: shallow gotos
  // never update `page.url`, so every shallow goto looked unfinished here and re-triggered
  // goto in an infinite loop (runaway memory + CPU).
  afterNavigate((navigation) => {
    untrack(() => {
      const url = new URL(getBrowserUrl().href);
      const urlTab = parseTab(url.searchParams.get("tab"));
      const existingId = url.searchParams.get("id");
      const targetFeature =
        (existingId ? appState.findOsmItemById(existingId)?.item.feature : undefined) ?? item.feature;

      if (navigation.type === "popstate") {
        activeTab = urlTab ?? "overview";
      } else if (urlTab) {
        activeTab = urlTab;
      }

      const tabForUrl = activeTab;
      let changed = false;

      // A cliff way page keeps its `?id=cliff/…` working-copy key: the way is not in the OSM
      // index, and rewriting it to `way-123` could collide with a dataset route way (issue #798)
      if (isCliffWaySlug(itemSlug)) {
        if (url.searchParams.get("id") !== itemSlug) {
          url.searchParams.set("id", itemSlug);
          changed = true;
        }
      } else if (targetFeature.type !== "geographic") {
        const id = `${targetFeature.type}-${targetFeature.id}`;
        if (url.searchParams.get("id") !== id) {
          url.searchParams.set("id", id);
          changed = true;
        }
        if (url.searchParams.has("osm")) {
          url.searchParams.delete("osm");
          changed = true;
        }
      }

      if (tabForUrl === "overview") {
        if (url.searchParams.has("tab")) {
          url.searchParams.delete("tab");
          changed = true;
        }
      } else if (url.searchParams.get("tab") !== tabForUrl) {
        url.searchParams.set("tab", tabForUrl);
        changed = true;
      }

      if (changed) void goto(url, { state: page.state, shallow: true, replace: true });
    });
  });

  const isFeatureDeletedUpstream = $derived.by(() => {
    if (item.feature.type === "geographic") return false;

    // Locally created features have a negative temporary id: they do not exist on OSM yet
    if (item.feature.id < 0) return false;

    const identifier = getStaticIdentifier(item.feature.type, item.feature.id);
    const refreshedFeatureState = appState.osmUser.refreshedFeatureStates[identifier];
    if (refreshedFeatureState === "pending") return false;

    if (!refreshedFeatureState) return false;

    return refreshedFeatureState.refreshedFeature === undefined;
  });

  const nearby = $derived(getNearbyDots((s) => appState.tree.getReactiveNode(s), itemSlug));

  const coordinates = $derived.by(() => {
    if (item.feature.type === "geographic") return undefined;
    const own = getCoordinates(item.feature);
    if (own) return own;
    // Areas mapped without a position are placed at the center of what they contain
    const inside = nearby.filter((d) => d.slug.startsWith(`${itemSlug}/`));
    if (inside.length === 0) return undefined;
    return {
      lat: inside.reduce((sum, d) => sum + d.lat, 0) / inside.length,
      lon: inside.reduce((sum, d) => sum + d.lon, 0) / inside.length,
    };
  });

  const bounds = $derived.by(() => {
    if (item.feature.type === "geographic" && item.feature.bbox) {
      return item.feature.bbox;
    }
    return undefined;
  });

  const isRoute = $derived(itemType === "route");
  const editable = $derived(appState.osmUser.loggedIn && item.feature.type === "node" && isRoute);
  const fallbackCoordinates = $derived(coordinates ? undefined : getFallbackCoordinates(itemSlug));
  const isAreaLike = $derived(item.feature.type === "geographic" || itemType === "area");

  /** A cliff or boulder way opened from its virtual sidebar row: it lives outside of the data
   * tree, so the page only offers the OSM data panel (issue #798) */
  const cliffPage = $derived(isCliffWaySlug(itemSlug) && item.feature.type === "way" ? item : undefined);

  // A multipitch route can be mapped with a bottom and a top point (issue #135)
  const isNodeRoutePart = $derived(
    isRoute &&
      item.feature.type === "node" &&
      (isRouteBottom(item.feature as OsmFeature) || isRouteTop(item.feature as OsmFeature)),
  );

  // Siblings of the parent sector, fetched to find the bottom/top companion of the current route
  let parentChildren = $state<Record<string, DataJSON>>({});
  $effect(() => {
    if (building || !isNodeRoutePart) {
      parentChildren = {};
      return;
    }
    const parentSlug = getParentSlug(itemSlug);
    if (!parentSlug) {
      parentChildren = {};
      return;
    }
    let cancelled = false;
    dataClient
      .getChildren(parentSlug)
      .then((children) => {
        if (!cancelled) parentChildren = children ?? {};
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });

  // Children of the visited place as raw features: the map feeds them into its cache right away,
  // before the whole dataset is downloaded (issue #521)
  const childrenFeatures = $derived.by(() =>
    Object.fromEntries(Object.entries(item.children ?? {}).map(([slug, child]) => [slug, child.feature])),
  );

  const companionSlugs = $derived.by(() => {
    const children = isNodeRoutePart
      ? parentChildren
      : Object.fromEntries(Object.entries(item.children ?? {}).map(([slug, child]) => [slug, child.feature]));
    return Object.fromEntries(routeCompanionsBySlug(findRoutePartPairs(children)));
  });

  /** Way ids that are members of a relation of the open place or of one of its loaded descendants
   * (issue #572): the cliff ways outside of these are not attached to a climbing area, and the map
   * draws them dashed. Deeper sectors count too, like in the attach dialog (issue #797) */
  const attachedWayIds = $derived.by(() => {
    const ids = new Set<number>();
    for (const { node } of appState.relationsInPlace(itemSlug)) {
      for (const member of node.feature.members) if (member.type === "way") ids.add(member.ref);
    }
    return ids;
  });

  /** The route subjects of the place and of its sectors, whose ascents the activity tab of an
   * area aggregates (issue #574) */
  const activityRefs = $derived.by(() => {
    const refs = new Map<string, { type: "node" | "way" | "relation"; id: number }>();
    const collect = (feature: (typeof item)["feature"] | undefined) => {
      if (!feature || feature.type === "geographic" || featureToType(feature) !== "route") return;
      refs.set(`${feature.type}-${feature.id}`, { type: feature.type, id: feature.id });
    };
    for (const child of Object.values(item.children ?? {})) {
      collect(child.feature);
      for (const grandchild of Object.values(child.children ?? {})) collect(grandchild.feature);
    }
    return [...refs.values()];
  });

  const routeCompanion = $derived.by(() => {
    if (!isNodeRoutePart) return undefined;
    const companionSlug = companionSlugs[itemSlug];
    const feature = companionSlug ? parentChildren[companionSlug] : undefined;
    if (!feature || feature.type === "geographic") return undefined;
    return { slug: companionSlug!, feature };
  });
  let diagnosticsStatus = $state<DiagnosticStatus>();

  $effect(() => {
    const targetSlug = itemSlug;
    const dbReady = localDb.ready;
    appState.osmUser.statsRevision;
    diagnosticsStatus = undefined;
    if (building) return;

    if (!isAreaLike) {
      const diagnostics = getFeatureDiagnostics(item.feature as OsmFeature);
      diagnosticsStatus = diagnostics.some((diagnostic) => diagnostic.severity === "error")
        ? "error"
        : diagnostics.length > 0
          ? "warning"
          : "clean";
      return;
    }
    if (!dbReady) return;

    let cancelled = false;
    localDb
      .getDiagnosticsStatus(targetSlug)
      .then((status) => {
        if (cancelled) return;
        diagnosticsStatus = status;
      })
      .catch((error) => {
        console.error("Failed to check diagnostics:", error);
      });
    return () => {
      cancelled = true;
    };
  });

  type AddKind = "route" | "crag" | "boulder" | "cliff";
  let placementMode = $state<"route" | "crag" | null>(null);
  /** Drawing of a cliff line or boulder polygon from clicked map points (issue #473) */
  let drawMode = $state<"cliff" | "boulder" | null>(null);
  let drawPoints = $state<{ lat: number; lon: number }[]>([]);
  let addDialogOpen = $state(false);
  let addDialogKind = $state<"route" | "crag">("route");
  let clickedCoordinates = $state<{ lat: number; lon: number } | undefined>(undefined);
  /** Instant route creation after a placement click: no dialog, no friction (issue #534) */
  let creatingRoute = $state(false);
  let routeCreationError = $state<string>();
  let coordinatesCopied = $state(false);

  function copyCoordinates() {
    if (!coordinates) return;
    void navigator.clipboard.writeText(`${coordinates.lat}, ${coordinates.lon}`);
    coordinatesCopied = true;
    setTimeout(() => (coordinatesCopied = false), 1500);
  }

  $effect(() => {
    if (effectiveTab !== "map") cancelAdding();
  });

  function cancelAdding() {
    placementMode = null;
    drawMode = null;
    drawPoints = [];
    routeCreationError = undefined;
  }

  async function onMapPlacementClick(coords: { lat: number; lon: number }) {
    if (!placementMode) return;
    const kind = placementMode;
    placementMode = null;
    if (kind === "crag") {
      addDialogKind = "crag";
      clickedCoordinates = coords;
      addDialogOpen = true;
      return;
    }
    // Routes are created right away in the closest sector, and the page navigates to the new
    // route; the name and grade can be set later (issue #534)
    creatingRoute = true;
    routeCreationError = undefined;
    try {
      const { parentSlug } = await resolvePlacementRegion(appState, coords, itemSlug);
      const parent = appState.tree.getReactiveNode(parentSlug);
      if (!parent) throw new Error("Could not load the parent sector.");
      const newSlug = appState.createRoute(parent, parentSlug, coords);
      const feature = parent.children?.[newSlug]?.feature;
      if (feature && feature.type !== "geographic") {
        void goto(getItemUrl(parentSlug, feature as OsmFeature));
      }
    } catch (createError) {
      routeCreationError = createError instanceof Error ? createError.message : "Could not create the route.";
    } finally {
      creatingRoute = false;
    }
  }

  function onDrawPoint(coords: { lat: number; lon: number }) {
    drawPoints = [...drawPoints, coords];
  }

  function finishDrawing() {
    if (!drawMode) return;
    const minimum = drawMode === "boulder" ? 3 : 2;
    if (drawPoints.length < minimum) return;
    // When the selected crag is a relation, the new way becomes one of its members
    appState.createCliffWay(drawMode, drawPoints, item.feature.type === "relation" ? itemSlug : undefined);
    cancelAdding();
  }

  // Cliffs of the region under the camera are shown on the map at any place, as soon as the
  // camera is deep enough for the region to be known (issue #536)
  const showCliffs = $derived(true);

  /** The "Add" menu of the map: routes, crags, boulders and cliffs can be added from any place */
  const addFeatures = $derived.by(() => {
    if (!appState.osmUser.loggedIn) return undefined;
    const kinds: AddKind[] = ["route", "crag", "boulder", "cliff"];
    return {
      kinds,
      active: (placementMode ?? drawMode) as AddKind | null,
      start: (kind: AddKind) => {
        const wasActive = (placementMode ?? drawMode) === kind;
        cancelAdding();
        if (wasActive) return;
        if (kind === "cliff" || kind === "boulder") drawMode = kind;
        else placementMode = kind;
      },
    };
  });
  const cliffsEditable = $derived(appState.osmUser.loggedIn === true);

  /** Parent picker of the cliff way being edited (issue #536) */
  let pickParentOpen = $state(false);
  let pickParentKey = $state<string>();

  function onCliffWayPickParent(key: string) {
    pickParentKey = key;
    pickParentOpen = true;
  }

  function onCliffWayPicked(slug: string) {
    if (!pickParentKey) return;
    const sectorName = getLocalizedName(appState.tree.getReactiveNode(slug)?.feature) ?? "the sector";
    // The failure cases (cliff or sector unknown) are reported instead of silently closing the
    // dialog without any change (issue #797)
    if (appState.moveCliffWayToSector(pickParentKey, slug)) {
      showToast(`The cliff was attached to ${sectorName}.`);
    } else {
      showToast(`The cliff could not be attached to ${sectorName}.`, { detail: "The sector is not loaded as a relation." });
    }
  }

  /** Creates a new sector under the open place, holding only the cliff way (issue #788) */
  function onCliffWayCreateSector(name: string) {
    const parent = appState.tree.getReactiveNode(itemSlug);
    if (!pickParentKey || !parent || parent.feature.type !== "relation") return;
    const sectorSlug = appState.createArea(parent, itemSlug, name);
    appState.moveCliffWayToSector(pickParentKey, sectorSlug);
    showToast(`The cliff was attached to the new sector ${name}.`);
  }

  /** Toggles the selected cliff way between cliff and boulder (issue #536) */
  async function onCliffWayChangeKind(key: string) {
    if (!(await ensureCliffWayVersioned(key))) {
      console.warn(`Could not fetch the current state of ${key} from the OSM API: the change was not recorded`);
      return;
    }
    const target = key.startsWith("rock/") ? "cliff" : "boulder";
    const newKey = changeCliffWayKind(appState.osmUser, key, target);
    if (newKey) setSelectedCliff(newKey);
  }

  /** Splits the cliff way in two at the selected node (issue #536) */
  async function onCliffWaySplit(key: string, nodeId: number) {
    if (!(await ensureCliffWayVersioned(key))) {
      console.warn(`Could not fetch the current state of ${key} from the OSM API: the split was not recorded`);
      return;
    }
    splitCliffWayAtNode(appState.osmUser, key, nodeId);
  }

  function onCliffMove(ref: string, position: { lat: number; lon: number }) {
    void moveCliffNode(appState.osmUser, ref, position);
  }

  // -------------------------------------------------------------------------------------------
  // Parking attachment (issue #651): a parking clicked on the base map becomes a `parking`
  // member of the open place relation, and navigation then starts there
  // -------------------------------------------------------------------------------------------
  const attachParkingPlace = $derived.by(() => {
    if (!appState.osmUser.loggedIn) return undefined;
    if (item.feature.type !== "relation" || featureToType(item.feature) !== "area") return undefined;
    return getLocalizedName(item.feature) ?? "this place";
  });

  function onAttachParking(parking: { type: "node" | "way"; ref: number }) {
    if (appState.attachParkingToPlace(itemSlug, parking)) {
      showToast(`Parking attached to ${attachParkingPlace} for navigation.`);
    }
  }

  /** Editing an existing way needs its current OSM versions: static copies (built from the
   * cliff tiles) fetch the way once, the first time it is edited (issues #473, #616) */
  async function onCliffWayMove(key: string, nodeId: number, position: { lat: number; lon: number }) {
    if (!(await ensureCliffWayVersioned(key))) {
      console.warn(`Could not fetch the current state of ${key} from the OSM API: the move was not recorded`);
      return;
    }
    appState.moveCliffWayNode(key, nodeId, position);
  }

  async function onCliffWayAddPoint(key: string, index: number, position: { lat: number; lon: number }) {
    if (!(await ensureCliffWayVersioned(key))) {
      console.warn(`Could not fetch the current state of ${key} from the OSM API: the point was not added`);
      return;
    }
    appState.insertCliffWayPoint(key, index, position);
  }

  async function onCliffWayDeletePoint(key: string, nodeId: number) {
    if (!(await ensureCliffWayVersioned(key))) {
      console.warn(`Could not fetch the current state of ${key} from the OSM API: the point was not removed`);
      return;
    }
    appState.deleteCliffWayPoint(key, nodeId);
  }

  // Route ways mapped as lines (issue #375): the way children of the current item are drawn on
  // the map even when they are not selected, and the nodes of the open way route are draggable.
  const routeWayIds = $derived.by(() => {
    const ids: number[] = [];
    for (const child of Object.values(item.children ?? {})) {
      const feature = child.feature;
      if (feature.type === "way" && feature.id > 0 && featureToType(feature) === "route") ids.push(feature.id);
    }
    return ids;
  });
  const wayNodesEditable = $derived(item.feature.type === "way" && appState.osmUser.loggedIn === true);

  function onWayNodeMove(node: OsmNode, position: { lat: number; lon: number }) {
    moveWayNode(appState.osmUser, node, position);
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === "Escape" && (placementMode || drawMode)) cancelAdding();
  }}
/>

{#if item.feature.type !== "geographic" && isFeatureDeletedUpstream}
  <OsmMissingFeature feature={item.feature} />
{/if}

{#if cliffPage}
  <!-- A cliff way has no overview, activity or diagnostics: only its OSM data panel (issue #798) -->
  <CliffPage item={cliffPage} slug={itemSlug} />
{:else}
<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
  <!-- Dev-only link to the same page on the production instance (issue #270) -->
  <ProdLinkButton />
  {#if item.feature.type === "geographic"}
    <h1 class="text-2xl font-semibold">
      {getLocalizedName(item.feature) || "No Name"}
    </h1>
    <RssFeedButton class="ms-auto" slug={itemSlug} />
  {:else if itemType === "gym"}
    <span aria-hidden="true" class="icon-[lucide--building] shrink-0 size-6 shrink-0"></span>
    <EditableName feature={item.feature} featureSlug={itemSlug} />
    <BookmarkButton class="ms-auto" feature={item.feature} />
  {:else}
    <EditableName feature={item.feature} featureSlug={itemSlug} />
    {#if itemType === "area"}
      <AreaKindPicker feature={item.feature} featureSlug={itemSlug} />
    {/if}
    {#if itemType === "route"}
      {@const routeTags = (item.feature as OsmFeature).tags ?? {}}
      {@const isProject = isProjectRoute(routeTags)}
      <EditableGrade
        feature={item.feature}
        grade={getGrade(routeTags)}
        featureSlug={itemSlug}
        gradedProject={isProject}
      />
      {#if isTradRoute(routeTags)}
        <TradCamIcon class="self-center" />
      {/if}
      {#if isIceRoute(routeTags)}
        <span
          aria-label="Ice / dry-tooling route"
          class="icon-[lucide--snowflake] shrink-0 size-3.5 self-center text-cyan-500"
        ></span>
      {/if}
      <EditableLength feature={item.feature} featureSlug={itemSlug} />
      <EditablePitches feature={item.feature} featureSlug={itemSlug} />
      <ClimbingStyles feature={item.feature} featureSlug={itemSlug} editable />
      <!-- Route rating next to the style (issue #298); community stats from the aggregator (issue #479).
           The ascents flag opens the activity tab (issue #525) -->
      <RouteRating feature={item.feature} community onshowactivity={() => onTabChange("activity")} />
    {/if}
    {#if itemType === "route"}
      <!-- Quick tick button (issue #253), just to the left of the to-do list button -->
      <div class="ms-auto flex items-center gap-1">
        <TickButton feature={item.feature} />
        <BookmarkButton feature={item.feature} />
      </div>
    {:else}
      <BookmarkButton class="ms-auto" feature={item.feature} />
    {/if}
  {/if}
</div>

<Tabs.Root value={effectiveTab} onValueChange={onTabChange} class="gap-4">
  <div class="border-b">
    <!-- On phones the tabs can overflow one row: wrap onto several rows instead (issue #81) -->
    <Tabs.List variant="line" class="max-md:h-fit max-md:w-full max-md:flex-wrap max-md:justify-start">
      <Tabs.Trigger value="overview">
        <span class="icon-[lucide--file-text] shrink-0 size-4"></span>
        <!-- @wc-context: Tab label: overview of the climbing item (route, crag, area or gym) -->
        Overview
      </Tabs.Trigger>
      <Tabs.Trigger value="map">
        <span class="icon-[lucide--map] shrink-0 size-4"></span>
        <!-- @wc-context: Tab label: interactive map showing the location of the climbing item -->
        Map
      </Tabs.Trigger>
      {#if itemType === "route" || itemType === "area"}
        <!-- Activity of a route or an area: ascents, bookmarks and comments (issues #524, #574) -->
        <Tabs.Trigger value="activity">
          <span class="icon-[lucide--flag] shrink-0 size-4"></span>
          <!-- @wc-context: Tab label: community activity on a route (ascents, bookmarks, comments) -->
          Activity
        </Tabs.Trigger>
      {/if}
      <Tabs.Trigger value="osm">
        <span class="icon-[lucide--database] shrink-0 size-4"></span>
        <!-- @wc-context: Tab label: OpenStreetMap tags and edit history -->
        Data
      </Tabs.Trigger>
      <Tabs.Trigger value="diagnostics">
        <span
          class={[
            "icon-[lucide--stethoscope] shrink-0 size-4",
            diagnosticsStatus === "error" && "text-destructive",
            diagnosticsStatus === "warning" && "text-amber-600 dark:text-amber-400",
            diagnosticsStatus === "clean" && "text-emerald-600 dark:text-emerald-400",
          ]}
          aria-label={diagnosticsStatus === "error"
            ? "Has errors"
            : diagnosticsStatus === "warning"
              ? "Has warnings"
              : diagnosticsStatus === "clean"
                ? "No issues"
                : undefined}
        ></span>
        <span>
          <!-- @wc-context: Tab label: problems found in the OpenStreetMap data of the climbing item -->
          Diagnostics
        </span>
      </Tabs.Trigger>
    </Tabs.List>
  </div>

  <Tabs.Content value="overview" class="flex flex-col gap-4">
    {#if !itemType}
      <ComponentParseFailed />
    {:else if itemType === "geographic"}
      <GeographicPage bind:item={item as DataTree<GeographicFolderElement>} />
    {:else if itemType === "area"}
      <AreaPage
        bind:item={item as DataTree<OsmFeature>}
        slug={itemSlug}
        {coordinates}
        onshowmap={() => onTabChange("map")}
      />
    {:else if itemType === "route"}
      <RoutePage
        bind:item={item as DataTree<OsmFeature>}
        slug={itemSlug}
        // Routes without their own position (mapped as ways) fall back to the parent crag's position
        coordinates={coordinates ?? fallbackCoordinates}
        onshowmap={() => onTabChange("map")}
        companion={routeCompanion}
      />
    {:else if itemType === "gym"}
      <GymPage bind:item={item as DataTree<OsmFeature>} slug={itemSlug} />
    {:else}
      <ComponentParseFailed />
    {/if}
  </Tabs.Content>

  <Tabs.Content value="activity" class="flex flex-col gap-4">
    {#if effectiveTab === "activity" && itemType === "route"}
      {#await import("./route-activity.svelte")}
        <Loader class="h-32" />
      {:then { default: RouteActivity }}
        <RouteActivity feature={item.feature as OsmFeature} />
      {/await}
    {:else if effectiveTab === "activity" && itemType === "area"}
      {#await import("./area-activity.svelte")}
        <Loader class="h-32" />
      {:then { default: AreaActivity }}
        <!-- The routes of the place and of its sectors, whose ascents the tab aggregates (issue #574) -->
        <AreaActivity refs={activityRefs} />
      {/await}
    {/if}
  </Tabs.Content>

  <Tabs.Content value="map" class="flex flex-col gap-2">
    {#if effectiveTab === "map"}
      {#snippet mapBubble()}
        {#if routeCreationError}
          <div class="flex flex-wrap items-center gap-2 rounded-md border bg-background/90 px-3 py-1.5 shadow-md backdrop-blur-sm">
            <span class="text-xs text-destructive">{routeCreationError}</span>
            <Button size="xs" variant="ghost" onclick={() => (routeCreationError = undefined)}>Dismiss</Button>
          </div>
        {:else if creatingRoute}
          <div class="flex items-center gap-2 rounded-md border bg-background/90 px-3 py-1.5 shadow-md backdrop-blur-sm">
            <span class="icon-[lucide--loader-circle] shrink-0 size-4 animate-spin text-muted-foreground"></span>
            <span class="text-xs text-muted-foreground">Creating the route in the closest sector…</span>
          </div>
        {:else if placementMode}
          <div class="flex items-center gap-2 rounded-md border bg-background/90 px-3 py-1.5 shadow-md backdrop-blur-sm">
            <span class="text-xs">Click the map to place the new {placementMode}.</span>
            <Button size="xs" variant="ghost" onclick={cancelAdding}>Cancel</Button>
          </div>
        {:else if drawMode}
          <div class="flex flex-wrap items-center gap-2 rounded-md border bg-background/90 px-3 py-1.5 shadow-md backdrop-blur-sm">
            <span class="text-xs">
              Click the map to draw the {drawMode} ({drawPoints.length}
              {drawPoints.length === 1 ? "point" : "points"} so far, {drawMode === "boulder" ? "at least 3" : "at least 2"}
              needed), then press Done.
            </span>
            <Button size="xs" onclick={finishDrawing} disabled={drawPoints.length < (drawMode === "boulder" ? 3 : 2)}>
              Done
            </Button>
            <Button size="xs" variant="ghost" onclick={cancelAdding}>Cancel</Button>
          </div>
        {/if}
      {/snippet}
      {#await import("#lib/components/location-map.svelte")}
        <Loader class="h-[calc(100dvh-13rem)] min-h-80 shrink-0" />
      {:then { default: LocationMap }}
        <LocationMap
          class="h-[calc(100dvh-13rem)] min-h-80 shrink-0"
          currentSlug={itemSlug}
          currentFeature={item.feature}
          {childrenFeatures}
          {coordinates}
          {fallbackCoordinates}
          {bounds}
          {placementMode}
          {addFeatures}
          {drawMode}
          {drawPoints}
          ondrawpoint={onDrawPoint}
          onmapclick={onMapPlacementClick}
          overlay={placementMode || drawMode || creatingRoute || routeCreationError ? mapBubble : undefined}
          draggable={editable}
          onmove={editable ? (pos) => appState.setCoordinates(itemSlug, pos) : undefined}
          {companionSlugs}
          cliffsEnabled={showCliffs}
          {cliffsEditable}
          {attachedWayIds}
          oncliffmove={cliffsEditable ? onCliffMove : undefined}
          oncliffwaymove={cliffsEditable ? onCliffWayMove : undefined}
          oncliffwayaddpoint={cliffsEditable ? onCliffWayAddPoint : undefined}
          oncliffwaydeletepoint={cliffsEditable ? onCliffWayDeletePoint : undefined}
          oncliffwaypickparent={cliffsEditable ? onCliffWayPickParent : undefined}
          oncliffwaychangekind={cliffsEditable ? onCliffWayChangeKind : undefined}
          oncliffwaysplit={cliffsEditable ? onCliffWaySplit : undefined}
          attachparkingplace={attachParkingPlace}
          onattachparking={onAttachParking}
          routeWays={routeWayIds}
          wayEditable={wayNodesEditable}
          onwaynodemove={wayNodesEditable ? onWayNodeMove : undefined}
        />
      {/await}
      {#if editable && coordinates}
        <p class="text-xs text-muted-foreground">Drag the point on the map to move the route.</p>
      {/if}
      <CliffParentPicker
        bind:open={pickParentOpen}
        cliffKey={pickParentKey}
        initialSlug={itemSlug}
        onpicked={onCliffWayPicked}
        oncreate={item.feature.type === "relation" ? onCliffWayCreateSector : undefined}
      />
      <MapAddDialog
        bind:open={addDialogOpen}
        kind={addDialogKind}
        coordinates={clickedCoordinates}
        currentSlug={itemSlug}
      />
    {/if}
  </Tabs.Content>

  <Tabs.Content value="osm" class="flex flex-col gap-4">
    {#if item.feature.type !== "geographic"}
      <div class="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        <!-- The element reference is itself the link to OSM (issue #663) -->
        {#if item.feature.id > 0}
          <a
            href={`https://www.openstreetmap.org/${item.feature.type}/${item.feature.id}`}
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2 hover:text-primary"
          >
            {item.feature.type}/{item.feature.id}
            <span aria-hidden="true" class="icon-[lucide--external-link] size-3.5"></span>
          </a>
        {:else}
          <span>{item.feature.type}/{item.feature.id}</span>
        {/if}
        {#if coordinates}
          <span>{coordinates.lat}, {coordinates.lon}</span>
          <Button type="button" variant="ghost" size="icon-xs" title="Copy coordinates" onclick={copyCoordinates}>
            {#if coordinatesCopied}
              <span aria-hidden="true" class="icon-[lucide--check] shrink-0 size-3.5"></span>
            {:else}
              <span aria-hidden="true" class="icon-[lucide--copy] shrink-0 size-3.5"></span>
            {/if}
            <span class="sr-only">Copy coordinates</span>
          </Button>
        {/if}
      </div>
      <EditableTags feature={item.feature} featureSlug={itemSlug} />
      {#if item.feature.type === "way" || (item.feature.type === "relation" && isRoute)}
        <!-- A route mapped as a way shows the data of all its nodes too (issue #280); a route
             grouping relation (via ferrata, multipitch) shows its member segments and their
             points: the parts carry no page of their own -->
        <OsmData element={item.feature} />
      {/if}
    {/if}
    {#if effectiveTab === "osm"}
      {#await import("#lib/components/pulse-panel.svelte")}
        <Loader class="h-32" />
      {:then { default: PulsePanel }}
        <PulsePanel {item} slug={itemSlug} />
      {/await}
    {/if}
  </Tabs.Content>

  <Tabs.Content value="diagnostics" class="flex flex-col gap-4">
    {#if effectiveTab === "diagnostics"}
      <!-- World overview of every diagnostic the app runs (issue #468) -->
      <a class="self-end text-sm text-primary hover:underline" href={resolve("/diagnostics/tagging")}>
        Worldwide diagnostics stats…
      </a>
      <DiagnosticsPanel {item} slug={itemSlug} />
    {/if}
  </Tabs.Content>

</Tabs.Root>
{/if}
