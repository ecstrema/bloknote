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
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import type { DataJSON } from "@bloknote/common";
  import { Button } from "#components/ui/button/index.js";
  import Loader from "#components/ui/loader.svelte";
  import { getFallbackCoordinates } from "#lib/data/route-location.js";
  import { getBrowserUrl } from "#lib/helpers/url.js";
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
    cliffWayEntry,
    ensureCliffWayVersioned,
    insertCliffWayPoint,
    moveCliffWayNode,
  } from "#lib/data/cliff-ways.svelte.js";
  import { moveWayNode } from "#lib/data/route-ways.svelte.js";
  import type { OsmNode } from "osm-api";
  import AreaKindPicker from "./area-kind-picker.svelte";

  type PageTab = "overview" | "map" | "osm" | "diagnostics";
  function parseTab(value: string | null): PageTab | undefined {
    if (value === "pulse") return "osm";
    return value === "overview" || value === "map" || value === "osm" || value === "diagnostics"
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
      if (!id) return undefined;
      const feature = appState.currentNode.current.feature;
      if (feature.type !== "geographic" && `${feature.type}-${feature.id}` === id) return undefined;
      return appState.findOsmItemById(id);
    });
    if (found) queriedItem = found;
    else if (id !== lastQueryId) queriedItem = undefined;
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

      if (targetFeature.type !== "geographic") {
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
  }

  function onMapPlacementClick(coords: { lat: number; lon: number }) {
    if (!placementMode) return;
    addDialogKind = placementMode;
    clickedCoordinates = coords;
    placementMode = null;
    addDialogOpen = true;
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

  // Cliffs of the region, shown on the map at high zoom while a crag is selected (issue #55)
  const showCliffs = $derived(itemType === "area");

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
  const cliffsEditable = $derived(showCliffs && appState.osmUser.loggedIn === true);

  function onCliffMove(ref: string, position: { lat: number; lon: number }) {
    void moveCliffNode(appState.osmUser, ref, position);
  }

  /** Editing an existing way needs its current OSM versions: static copies (built from the
   * cliffs.json download) fetch the way once, the first time it is edited (issue #473) */
  async function onCliffWayMove(key: string, nodeId: number, position: { lat: number; lon: number }) {
    if (!(await ensureCliffWayVersioned(key))) {
      console.warn(`Could not fetch the current state of ${key} from the OSM API: the move was not recorded`);
      return;
    }
    const node = cliffWayEntry(key)?.nodes.find((n) => n.id === nodeId);
    if (node) moveCliffWayNode(appState.osmUser, key, node, position);
  }

  async function onCliffWayAddPoint(key: string, index: number, position: { lat: number; lon: number }) {
    if (!(await ensureCliffWayVersioned(key))) {
      console.warn(`Could not fetch the current state of ${key} from the OSM API: the point was not added`);
      return;
    }
    insertCliffWayPoint(appState.osmUser, key, index, position);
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
      <!-- Route rating next to the style (issue #298); community stats from the aggregator (issue #479) -->
      <RouteRating feature={item.feature} community />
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
      <Tabs.Trigger value="osm">
        <span class="icon-[lucide--database] shrink-0 size-4"></span>
        <!-- @wc-context: Tab label: OpenStreetMap tags and edit history -->
        OSM Data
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

  <Tabs.Content value="map" class="flex flex-col gap-2">
    {#if effectiveTab === "map"}
      {#if appState.osmUser.loggedIn && (placementMode || drawMode)}
        <div class="flex flex-wrap items-center gap-2">
          {#if placementMode}
            <span class="text-xs text-muted-foreground">Click on the map to place the new {placementMode}.</span>
          {:else}
            <span class="text-xs text-muted-foreground">
              Click on the map to draw the {drawMode} ({drawPoints.length}
              {drawPoints.length === 1 ? "point" : "points"} so far, {drawMode === "boulder" ? "at least 3" : "at least 2"}
              needed), then press Done.
            </span>
            <Button size="xs" onclick={finishDrawing} disabled={drawPoints.length < (drawMode === "boulder" ? 3 : 2)}>
              Done
            </Button>
          {/if}
          <Button size="xs" variant="ghost" onclick={cancelAdding}>Cancel</Button>
        </div>
      {/if}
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
          draggable={editable}
          onmove={editable ? (pos) => appState.setCoordinates(itemSlug, pos) : undefined}
          {companionSlugs}
          cliffsEnabled={showCliffs}
          {cliffsEditable}
          oncliffmove={cliffsEditable ? onCliffMove : undefined}
          oncliffwaymove={cliffsEditable ? onCliffWayMove : undefined}
          oncliffwayaddpoint={cliffsEditable ? onCliffWayAddPoint : undefined}
          oncliffwaydeletepoint={cliffsEditable ? onCliffWayDeletePoint : undefined}
          routeWays={routeWayIds}
          wayEditable={wayNodesEditable}
          onwaynodemove={wayNodesEditable ? onWayNodeMove : undefined}
        />
      {/await}
      {#if editable && coordinates}
        <p class="text-xs text-muted-foreground">Drag the marker on the map to move the route.</p>
      {/if}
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
        <span>{item.feature.type}/{item.feature.id}</span>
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
        {#if item.feature.id > 0}
          <a
            href={`https://www.openstreetmap.org/${item.feature.type}/${item.feature.id}`}
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground"
          >
            View on OpenStreetMap
            <span aria-hidden="true" class="icon-[lucide--external-link] shrink-0 size-3.5"></span>
          </a>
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
        All diagnostics worldwide…
      </a>
      <DiagnosticsPanel {item} slug={itemSlug} />
    {/if}
  </Tabs.Content>

</Tabs.Root>
