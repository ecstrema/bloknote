<script module lang="ts">
  import "maplibre-gl/dist/maplibre-gl.css";
  import { mount, unmount } from "svelte";
  import {
    Map as MapLibreMap,
    Marker,
    Popup,
    NavigationControl,
    GeolocateControl,
    TerrainControl,
    ScaleControl,
    type GeoJSONSource,
    type IControl,
    type MapLayerMouseEvent,
    type MapMouseEvent,
  } from "#lib/maplibre.js";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { dataClient } from "#lib/data/network/data-client.js";
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import type { MapElementFeature, TopLevelPoint } from "#lib/data/db/types.js";
  import type { Feature, FeatureCollection } from "geojson";
  import { FEATURE_COLORS, computeSectorStats, getCoordinates, type SectorStats } from "@bloknote/osm-climbing";
  import type { OsmFeature, OsmNode } from "osm-api";
  import { featureToType } from "#lib/data/parse/data.js";
  import { getRouteWays, movedWayNodes, type RouteWayGeometry } from "#lib/data/route-ways.svelte.js";
  import { setMapCenterProvider } from "./map-center.js";
  import { addTerrainSource } from "./map-controls.js";
  import { searchState } from "./shell/sidebar/search-state.svelte.js";
  import {
    CLIFFS_MIN_ZOOM,
    CLIMBING_LAYERS,
    CLUSTER_COUNT_PROPERTIES,
    DRAWING_LAYERS,
    applyElementTypeVisibility,
    cliffPopupHtml,
    clusterPieCounts,
    clusterPieImage,
    featureToMapElement,
    formatPopupHtml,
    isClusteredElement,
    partitionMapElements,
    PIE_PIXEL_RATIO,
    sentCheckImage,
    VECTOR_STYLE,
  } from "./location-map-helper.js";
  import {
    cliffIsPending,
    cliffPosition,
    createdCliffs,
    getRegionCliffs,
    movedCliffs,
    type CliffPoint,
  } from "#lib/data/cliffs.svelte.js";
  import {
    cliffWayCoordinates,
    cliffWayEntry,
    createdCliffWays,
    editedCliffWays,
    ensureCliffWayVersioned,
    fetchCliffWayGeometry,
    movedCliffWayNodes,
    registerStaticCliffWay,
    type CliffWayGeometry,
  } from "#lib/data/cliff-ways.svelte.js";
  import { getFallbackCoordinates } from "#lib/data/route-location.js";
  import {
    findCandidateRegionSlugs,
    loadHierarchyIndex,
    pickBestRegionSlug,
  } from "#lib/data/region-locator.svelte.js";
  import { cliffSelection, setSelectedCliff, setSelectedCliffNode } from "./selected-cliff.svelte.js";
  import MapLegend from "./map-legend.svelte";
  import ClusterChartPreview from "./cluster-chart-preview.svelte";

  // One map (and WebGL context) for the whole app: kept across page navigation.
  let shared: { map: MapLibreMap; element: HTMLDivElement } | undefined;
  let dragMarker: Marker | undefined;
  /** Pin dropped at the picked location while placing a route or sector (issue #389) */
  let placementMarker: Marker | undefined;
  let currentOnmove: ((position: { lat: number; lon: number }) => void) | undefined;
  let currentOnmapclick: ((position: { lat: number; lon: number }) => void) | undefined;
  let activePlacementMode: "route" | "crag" | null = null;
  /** False until the view was first set to a place */
  let positioned = false;
  /** True once the user moved the map themselves: later target moves then re-center gently instead of flying */
  let userPositioned = false;
  /**
   * Key of the target the camera currently flies to or sits on. Repeated moveToTarget calls for the
   * same target (the reactive data updates several times while a page loads) must not restart the
   * move: a restart cancels the running animation mid-way and leaves the map at an intermediate
   * zoom after a page reload on the map tab (issue #192).
   */
  let cameraTargetKey: string | undefined;

  let activeHighlightSlug = "";
  /** Companion lookup (slug -> bottom/top slug) for the routes of the current page */
  let companionLookup: Record<string, string> = {};
  /** Set while a lasso drag just finished, so the click that follows does not navigate */
  let suppressNextClick = false;
  let allElementsLoaded = $state(false);
  /**
   * Features currently held by the map sources, by slug (issue #518): the memoized full
   * collection once the camera spans the world — clustering needs every point — or the features
   * of the visited viewports, pruned as the camera moves, so the main thread holds one screen of
   * features instead of the ~100k of the whole dataset.
   *
   * This Map is the single source of truth: the map sources are pushed straight from it
   * (setElementsSourceData). Do not keep a separate snapshot of its features in a reassigned
   * module `let`: the i18n transform makes such a variable's object literal read reactive state,
   * so the compiler turns it into a derived signal — and effects writing it while also reading it
   * loop forever (effect_update_depth_exceeded).
   */
  const featureCache = new Map<string, MapElementFeature>();
  const loadedSlugs = new Set<string>();
  let sharedColorMode: "grade" | "type" | "both" = "both";
  /** Slugs currently selected through the sidebar (or a map lasso), highlighted on the map */
  let activeSelectionSlugs: string[] = [];
  /**
   * Slugs matching the active search/chart filters: features outside this set are faded.
   * Undefined when no filter is active: nothing is dimmed.
   */
  let dimMatches: ReadonlySet<string> | undefined;
  /** Set by the LocationMap instance, which has access to the sidebar selection context */
  let lassoSelect: ((slugs: string[]) => void) | undefined;
  /** Set by the LocationMap instance, which has access to the sidebar selection context */
  let clearSidebarSelection: (() => void) | undefined;

  function setSharedColorMode(mode: "grade" | "type" | "both") {
    sharedColorMode = mode;
    if (shared?.map) applyColorMode(shared.map, mode);
  }

  setMapCenterProvider(() => {
    if (!shared || !shared.element.isConnected || !positioned) return undefined;
    const center = shared.map.getCenter();
    return { lat: center.lat, lon: center.lng };
  });

  // ---------------------------------------------------------------------------------------------
  // Cliffs (issue #55)
  // ---------------------------------------------------------------------------------------------

  let cliffLayerEnabled = $state(false);
  let cliffEditingEnabled = $state(false);
  /** Cliffs of the region under the camera, downloaded once the camera is deep enough (issue #536) */
  let cliffs: CliffPoint[] = $state.raw([]);
  /** Ref of a cliff node being dragged, with its live position */
  let draggingCliff: { ref: string; lon: number; lat: number } | undefined = $state.raw();

  let currentOnCliffMove: ((ref: string, position: { lat: number; lon: number }) => void) | undefined;
  let currentOnCliffWayMove:
    | ((key: string, nodeId: number, position: { lat: number; lon: number }) => void)
    | undefined;
  let currentOnCliffWayAddPoint:
    | ((key: string, index: number, position: { lat: number; lon: number }) => void)
    | undefined;
  let currentOnCliffWayDeletePoint: ((key: string, nodeId: number) => void) | undefined;
  let currentOnCliffWayPickParent: ((key: string) => void) | undefined;
  let currentOnCliffWayChangeKind: ((key: string) => void) | undefined;
  let currentOnCliffWaySplit: ((key: string, nodeId: number) => void) | undefined;

  /** Node id of a cliff way node being dragged, with the way holding it and the live position */
  let draggingCliffWayNode:
    | { key: string; nodeId: number; lon: number; lat: number }
    | undefined = $state.raw();
  /** DOM markers of the selected cliff: one draggable marker per point, plus point insertion buttons */
  let cliffEditMarkers: Marker[] = [];
  /** The two insertion markers of the open ends: kept a few pixels beyond the endpoint in screen
   * space, so they neither fall off the window nor sit a whole segment away (issue #473 feedback) */
  let cliffEndInsertMarkers: { marker: Marker; end: [number, number]; neighbor: [number, number] }[] = [];

  /** Live in-progress drawing state (cliff line or boulder polygon), synced from the instance */
  let activeDrawMode: "cliff" | "boulder" | null = null;
  let currentDrawPoints: { lat: number; lon: number }[] = [];
  let currentOnDrawPoint: ((position: { lat: number; lon: number }) => void) | undefined;

  function cliffFeature(ref: string, name: string, created: boolean, lon: number, lat: number) {
    return {
      type: "Feature" as const,
      geometry: { type: "Point" as const, coordinates: [lon, lat] },
      properties: { ref, name, created, pending: cliffIsPending(ref), elementType: "cliff" },
    };
  }

  /** GeoJSON geometry of a drawn cliff way: a line for cliffs, a filled polygon for boulders */
  function cliffWayFeature(key: string, name: string, created: boolean, entry: CliffWayGeometry) {
    const coordinates = cliffWayCoordinates(entry, draggingCliffWayNode);
    const closed = entry.way.nodes.length > 2 && entry.way.nodes[0] === entry.way.nodes.at(-1);
    return {
      type: "Feature" as const,
      geometry:
        closed && coordinates.length >= 3
          ? { type: "Polygon" as const, coordinates: [coordinates] }
          : { type: "LineString" as const, coordinates },
      properties: {
        ref: key,
        name,
        created,
        pending: true,
        elementType: "cliff",
        // Not a member of a climbing area of the open place: drawn dashed (issue #572)
        detached: !currentAttachedWayIds?.has(entry.way.id),
      },
    };
  }

  function cliffFeatures(): FeatureCollection {
    const features: Feature[] = [];
    for (const point of cliffs) {
      // Cliff ways are drawn as lines with their real geometry (issues #246, #473): the full way
      // nodes are fetched from OSM when the static cliffs.json only carries a decimated path.
      // A dragged cliff overrides the geometry with a single point at the live position.
      if (point.id.startsWith("w")) {
        // Every visible way gets a working copy right away, so its nodes are known and can be
        // selected and dragged while a cliff is being edited (issue #536)
        const key = `cliff/${point.id}`;
        if (!cliffWayEntry(key)) registerStaticCliffWay(key, point);
        const edited = cliffWayEntry(key);
        if (edited) {
          features.push(cliffWayFeature(key, point.name ?? "", false, edited));
          continue;
        }
      }
      const dragging = draggingCliff?.ref === point.id ? draggingCliff : undefined;
      if (!dragging && point.geometry && point.geometry.length > 1) {
        features.push({
          type: "Feature" as const,
          geometry: { type: "LineString" as const, coordinates: point.geometry },
          properties: {
            ref: point.id,
            name: point.name ?? "",
            created: false,
            pending: cliffIsPending(point.id),
            elementType: "cliff",
            detached: point.id.startsWith("w") ? !currentAttachedWayIds?.has(Number(point.id.slice(1))) : undefined,
          },
        });
        continue;
      }
      const position = dragging ?? cliffPosition(point);
      features.push(cliffFeature(point.id, point.name ?? "", false, position.lon, position.lat));
    }
    for (const [key, entry] of createdCliffWays) {
      features.push(cliffWayFeature(key, entry.way.tags?.name ?? "", true, entry));
    }
    for (const node of createdCliffs.values()) {
      features.push(cliffFeature(`n${node.id}`, node.tags?.name ?? "", true, node.lon, node.lat));
    }
    return { type: "FeatureCollection", features };
  }

  /**
   * One point feature per unique node of every visible cliff way (issue #536): the layer makes
   * all the visible cliff nodes selectable and draggable while a cliff is being edited, not only
   * the nodes of the selected way. Empty while no cliff is being edited.
   */
  function cliffEditNodeFeatures(): FeatureCollection {
    const features: Feature[] = [];
    if (!cliffEditingEnabled) return { type: "FeatureCollection", features };
    const pushNodes = (key: string, entry: CliffWayGeometry) => {
      const closed = entry.way.nodes.length > 2 && entry.way.nodes[0] === entry.way.nodes.at(-1);
      const coordinates = cliffWayCoordinates(entry);
      const unique = closed ? coordinates.slice(0, -1) : coordinates;
      unique.forEach((position, index) => {
        const nodeId = entry.way.nodes[index]!;
        features.push({
          type: "Feature" as const,
          geometry: { type: "Point" as const, coordinates: position },
          properties: {
            key,
            nodeId,
            elementType: "cliff-edit-node",
            selected: cliffSelection.key === key && cliffSelection.nodeId === nodeId,
            pending: nodeId < 0 || movedCliffWayNodes.has(nodeId),
          },
        });
      });
    };
    for (const point of cliffs) {
      if (!point.id.startsWith("w")) continue;
      const entry = cliffWayEntry(`cliff/${point.id}`);
      if (entry) pushNodes(`cliff/${point.id}`, entry);
    }
    for (const [key, entry] of createdCliffWays) pushNodes(key, entry);
    return { type: "FeatureCollection", features };
  }

  function refreshCliffSource() {
    const map = shared?.map;
    if (!map) return;
    map.getSource<GeoJSONSource>("cliff-points")?.setData(cliffFeatures());
    map.getSource<GeoJSONSource>("cliff-edit-nodes")?.setData(cliffEditNodeFeatures());
  }

  /** Region whose cliffs were loaded, to avoid reloading on every move */
  let loadedRegion = "";

  /** True while the cliffs.json of the current region is being resolved or downloaded (issue #568) */
  let cliffsLoading = $state(false);

  /** Way ids that are members of a climbing area of the open place (issue #572): cliff ways
   * outside of this set are drawn dashed. Mirrored from the prop, which is declared below. */
  let currentAttachedWayIds: Set<number> | undefined;

  /** Resolves the region slug under the map center, reusing the previous answer while the camera
   * barely moved: the hierarchy walk runs on every moveend otherwise (issue #536) */
  let regionResolution: { lon: number; lat: number; slug: string | undefined } | undefined;

  async function regionUnderMapCenter(map: MapLibreMap): Promise<string | undefined> {
    const center = map.getCenter();
    const previous = regionResolution;
    if (previous && Math.abs(previous.lon - center.lng) < 0.02 && Math.abs(previous.lat - center.lat) < 0.02) {
      return previous.slug;
    }
    const index = await loadHierarchyIndex();
    const candidates = index ? findCandidateRegionSlugs(index, center.lng, center.lat) : [];
    const slug = index ? pickBestRegionSlug(candidates, index) : undefined;
    regionResolution = { lon: center.lng, lat: center.lat, slug };
    return slug;
  }

  async function loadRegionCliffs(map: MapLibreMap) {
    if (!cliffLayerEnabled || map.getZoom() < CLIFFS_MIN_ZOOM) {
      cliffsLoading = false;
      return;
    }
    // The cliffs of the region the camera is zoomed into are shown, whether or not a crag is
    // selected (issue #536): the region is resolved from the region boundaries
    cliffsLoading = true;
    const region = await regionUnderMapCenter(map);
    if (!region) {
      if (loadedRegion) {
        loadedRegion = "";
        cliffs = [];
        refreshCliffSource();
      }
      cliffsLoading = false;
      return;
    }
    if (loadedRegion === region) {
      cliffsLoading = false;
      return;
    }
    loadedRegion = region;
    const data = await getRegionCliffs(region);
    // The camera may have moved to another region while the download ran
    if (loadedRegion !== region) return;
    cliffs = data?.cliffs ?? [];
    cliffsLoading = false;
    refreshCliffSource();
  }

  function updateCliffLayerVisibility() {
    if (!shared?.map || !shared.map.getLayer("cliff-points")) return;
    for (const layer of [
      "cliff-points",
      "cliff-ways",
      "cliff-ways-detached",
      "cliff-way-labels",
      "cliff-areas",
      "cliff-edit-nodes",
    ]) {
      if (shared.map.getLayer(layer)) {
        shared.map.setLayoutProperty(layer, "visibility", cliffLayerEnabled ? "visible" : "none");
      }
    }
  }

  /** Pushes the in-progress drawing (cliff line or boulder polygon) into the drawing source */
  function refreshDrawingSource(map: MapLibreMap) {
    const source = map.getSource<GeoJSONSource>("drawing");
    if (!source) return;
    const features: Feature[] = currentDrawPoints.map((point) => ({
      type: "Feature" as const,
      geometry: { type: "Point" as const, coordinates: [point.lon, point.lat] },
      properties: {},
    }));
    if (currentDrawPoints.length >= 2) {
      const coordinates = currentDrawPoints.map((point) => [point.lon, point.lat] as [number, number]);
      if (activeDrawMode === "boulder" && currentDrawPoints.length >= 3) coordinates.push(coordinates[0]!);
      features.push({ type: "Feature" as const, geometry: { type: "LineString" as const, coordinates }, properties: {} });
    }
    source.setData({ type: "FeatureCollection", features });
  }

  /** Pushes the highlighted line of the selected cliff way into the cliff-selected source */
  function refreshSelectedCliffSource(map: MapLibreMap) {
    const source = map.getSource<GeoJSONSource>("cliff-selected");
    if (!source) return;
    const entry = cliffSelection.key ? cliffWayEntry(cliffSelection.key) : undefined;
    if (!entry) {
      source.setData({ type: "FeatureCollection", features: [] });
      return;
    }
    source.setData({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature" as const,
          geometry: { type: "LineString" as const, coordinates: cliffWayCoordinates(entry, draggingCliffWayNode) },
          properties: {},
        },
      ],
    });
  }

  function removeCliffEditMarkers() {
    for (const marker of cliffEditMarkers) marker.remove();
    cliffEditMarkers = [];
    cliffEndInsertMarkers = [];
  }

  function cliffVertexElement(created: boolean) {
    const element = document.createElement("div");
    element.className = `cliff-vertex-marker${created ? " created" : ""}`;
    return element;
  }

  function cliffInsertElement() {
    const element = document.createElement("button");
    element.type = "button";
    element.className = "cliff-insert-marker";
    element.textContent = "+";
    element.title = "Click or drag to add a point here";
    return element;
  }

  /** A few pixels beyond `end`, away from `neighbor` in screen space: the offset stays constant
   * at every zoom, unlike the world-space extension that could leave the window entirely */
  function endInsertPosition(map: MapLibreMap, end: [number, number], neighbor: [number, number]): [number, number] {
    const endPx = map.project(end);
    const neighborPx = map.project(neighbor);
    const dx = endPx.x - neighborPx.x;
    const dy = endPx.y - neighborPx.y;
    const length = Math.hypot(dx, dy) || 1;
    const offset = 16; // px past the vertex marker, about its own diameter
    const lngLat = map.unproject([endPx.x + (dx / length) * offset, endPx.y + (dy / length) * offset]);
    return [lngLat.lng, lngLat.lat];
  }

  /** Re-anchors the end insertion markers while the map moves, keeping the pixel offset constant */
  function syncCliffEndInsertMarkers() {
    const map = shared?.map;
    if (!map) return;
    for (const entry of cliffEndInsertMarkers) entry.marker.setLngLat(endInsertPosition(map, entry.end, entry.neighbor));
  }

  /** Builds the editing markers of the selected cliff way (issue #473) */
  function refreshCliffSelection(map: MapLibreMap) {
    removeCliffEditMarkers();
    refreshSelectedCliffSource(map);
    const key = cliffSelection.key;
    if (!cliffEditingEnabled || !key || !key.includes("/w")) return;
    const wayId = Number(key.slice(key.indexOf("/w") + 2));
    let entry = createdCliffWays.get(key) ?? editedCliffWays.get(key);
    if (!entry && wayId > 0) {
      // Build the working copy from the static cliffs.json download: the geometry and the node
      // ids are already there, the OSM API is never used to view cliffs (issue #473)
      const point = cliffs.find((candidate) => candidate.id === key.slice(key.indexOf("/") + 1));
      if (point) {
        registerStaticCliffWay(key, point);
        entry = cliffWayEntry(key);
      }
    }
    if (!entry) {
      // Legacy cliffs.json without node ids: the only way to get an editable copy is the OSM API
      if (wayId > 0) {
        void fetchCliffWayGeometry(wayId).then((fetched) => {
          if (cliffSelection.key === key && fetched) refreshCliffSelection(map);
        });
      }
      return;
    }
    if (entry.static && wayId > 0) {
      // The static copy carries no OSM versions: fetch the way once, so the first edit records a
      // change the changeset upload accepts. The markers rebuild from the fetched copy.
      void fetchCliffWayGeometry(wayId).then((fetched) => {
        if (cliffSelection.key === key && fetched) refreshCliffSelection(map);
      });
    }

    const created = createdCliffWays.has(key);
    const closed = entry.way.nodes.length > 2 && entry.way.nodes[0] === entry.way.nodes.at(-1);
    const coordinates = cliffWayCoordinates(entry);
    const unique = closed ? coordinates.slice(0, -1) : coordinates;

    const addVertexMarker = (position: [number, number], nodeId: number) => {
      const element = cliffVertexElement(created);
      if (cliffSelection.nodeId === nodeId) element.classList.add("selected");
      element.title = "Drag to move, click to select the node, right-click to remove";
      // Clicking a node selects it: the toolbar then offers to split the way there or to delete
      // the node (issue #536)
      element.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        setSelectedCliffNode(nodeId);
        refreshCliffSelection(map);
        refreshCliffSource();
      });
      element.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        currentOnCliffWayDeletePoint?.(key, nodeId);
        refreshCliffSelection(map);
        refreshCliffSource();
        refreshSelectedCliffSource(map);
      });
      const marker = new Marker({ element, draggable: true })
        .setLngLat(position)
        .addTo(map);
      marker.on("drag", () => {
        const lngLat = marker.getLngLat();
        draggingCliffWayNode = { key, nodeId, lon: lngLat.lng, lat: lngLat.lat };
        refreshCliffSource();
        refreshSelectedCliffSource(map);
      });
      marker.on("dragend", () => {
        const drag = draggingCliffWayNode;
        draggingCliffWayNode = undefined;
        const lngLat = marker.getLngLat();
        if (drag?.key === key && drag.nodeId === nodeId) {
          currentOnCliffWayMove?.(key, nodeId, { lat: lngLat.lat, lon: lngLat.lng });
        }
        refreshCliffSource();
        refreshSelectedCliffSource(map);
      });
      cliffEditMarkers.push(marker);
    };
    unique.forEach((position, index) => addVertexMarker(position, entry.way.nodes[index]!));

    /** The + markers insert a point on click, or can be dragged directly to create it in place */
    const addInsertMarker = (position: [number, number], index: number) => {
      const element = cliffInsertElement();
      const marker = new Marker({ element, draggable: true }).setLngLat(position).addTo(map);
      const insert = () => {
        const lngLat = marker.getLngLat();
        currentOnCliffWayAddPoint?.(key, index, { lat: lngLat.lat, lon: lngLat.lng });
        refreshCliffSelection(map);
        refreshCliffSource();
        refreshSelectedCliffSource(map);
      };
      element.addEventListener("click", (e) => {
        e.stopPropagation();
        insert();
      });
      // During an active drag the marker element gets pointer-events: none, so the click listener
      // cannot fire afterwards; the insertion happens once on drop
      marker.on("dragend", insert);
      cliffEditMarkers.push(marker);
      return marker;
    };

    if (closed) {
      // A ring has no ends: one insertion button per segment, including the closing one
      for (let i = 0; i < unique.length; i++) {
        const a = unique[i]!;
        const b = unique[(i + 1) % unique.length]!;
        addInsertMarker([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], i + 1);
      }
    } else {
      for (let i = 0; i + 1 < coordinates.length; i++) {
        const a = coordinates[i]!;
        const b = coordinates[i + 1]!;
        addInsertMarker([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], i + 1);
      }
      const first = coordinates[0]!;
      const second = coordinates[1]!;
      const last = coordinates.at(-1)!;
      const beforeLast = coordinates.at(-2)!;
      cliffEndInsertMarkers.push({ marker: addInsertMarker(endInsertPosition(map, first, second), 0), end: first, neighbor: second });
      cliffEndInsertMarkers.push({
        marker: addInsertMarker(endInsertPosition(map, last, beforeLast), coordinates.length),
        end: last,
        neighbor: beforeLast,
      });
    }
  }

  /** Starts dragging an existing cliff node (only nodes can be moved) */
  function onCliffMouseDown(map: MapLibreMap, e: MapLayerMouseEvent) {
    const ref = e.features?.[0]?.properties?.ref as string | undefined;
    if (!cliffEditingEnabled || !ref || !ref.startsWith("n") || e.originalEvent?.button !== 0) return;
    e.preventDefault();
    // Freeze the camera while the point is dragged, like the draggable markers do
    map.dragPan.disable();
    map.getCanvas().style.cursor = "grabbing";
    const onMove = (ev: MapMouseEvent) => {
      draggingCliff = { ref, lon: ev.lngLat.lng, lat: ev.lngLat.lat };
      refreshCliffSource();
    };
    map.on("mousemove", onMove);
    window.addEventListener(
      "mouseup",
      () => {
        map.off("mousemove", onMove);
        map.dragPan.enable();
        map.getCanvas().style.cursor = "";
        const drag = draggingCliff;
        draggingCliff = undefined;
        if (drag?.ref === ref) currentOnCliffMove?.(ref, { lat: drag.lat, lon: drag.lon });
        else refreshCliffSource();
      },
      { once: true },
    );
  }

  /**
   * Starts dragging a node of any visible cliff way (issue #536): all the visible cliff nodes are
   * selectable and draggable while a cliff is being edited, not only the nodes of the selected
   * one. The move is recorded through the same callback as the selected way's nodes, which
   * fetches the current OSM versions of static copies first.
   */
  function onCliffWayNodeMouseDown(map: MapLibreMap, e: MapLayerMouseEvent) {
    const properties = e.features?.[0]?.properties as { key?: string; nodeId?: number } | undefined;
    const key = properties?.key;
    const nodeId = properties?.nodeId;
    if (!cliffEditingEnabled || !key || nodeId === undefined || e.originalEvent?.button !== 0) return;
    e.preventDefault();
    // Freeze the camera while the node is dragged, like the draggable markers do
    map.dragPan.disable();
    map.getCanvas().style.cursor = "grabbing";
    const onMove = (ev: MapMouseEvent) => {
      draggingCliffWayNode = { key, nodeId, lon: ev.lngLat.lng, lat: ev.lngLat.lat };
      refreshCliffSource();
      refreshSelectedCliffSource(map);
    };
    map.on("mousemove", onMove);
    window.addEventListener(
      "mouseup",
      () => {
        map.off("mousemove", onMove);
        map.dragPan.enable();
        map.getCanvas().style.cursor = "";
        const drag = draggingCliffWayNode;
        draggingCliffWayNode = undefined;
        if (drag?.key === key && drag.nodeId === nodeId) {
          currentOnCliffWayMove?.(key, nodeId, { lat: drag.lat, lon: drag.lon });
        }
        refreshCliffSource();
        refreshSelectedCliffSource(map);
      },
      { once: true },
    );
  }

  // ---------------------------------------------------------------------------------------------

  // ---------------------------------------------------------------------------------------------
  // Route ways (issue #375)
  // ---------------------------------------------------------------------------------------------

  /** Fetched geometry of the route ways around the current view */
  let routeWaysData: RouteWayGeometry[] = $state.raw([]);
  /** Ref of a route way node being dragged, with its live position */
  let draggingWayNode: { nodeId: number; lon: number; lat: number } | undefined = $state.raw();
  /** Whether the nodes of the currently open route way can be dragged (logged in, editable page) */
  let wayNodesEditable = false;
  let currentOnWayNodeMove: ((node: OsmNode, position: { lat: number; lon: number }) => void) | undefined;
  /** Way context of the current page, kept for the redraws happening during a node drag */
  let wayContext: { wayId: number | undefined; slug: string } = { wayId: undefined, slug: "" };

  /** Current position of a way node: the live drag wins, then the pending moves, then OSM */
  function wayNodePosition(node: OsmNode): [number, number] {
    if (draggingWayNode?.nodeId === node.id) return [draggingWayNode.lon, draggingWayNode.lat];
    const moved = movedWayNodes.get(node.id);
    return moved ? [moved.final.lon, moved.final.lat] : [node.lon, node.lat];
  }

  /** Pushes the route way geometry into the map sources: sibling lines, highlighted line, nodes */
  function refreshWaySources(map: MapLibreMap) {
    const current = routeWaysData.find((geometry) => geometry.way.id === wayContext.wayId);
    const others = routeWaysData.filter((geometry) => geometry.way.id !== wayContext.wayId);
    const lineFeature = (geometry: RouteWayGeometry, elementType: string) => ({
      type: "Feature" as const,
      geometry: { type: "LineString" as const, coordinates: geometry.nodes.map(wayNodePosition) },
      properties: { slug: wayContext.slug, elementType, wayId: geometry.way.id },
    });
    map.getSource<GeoJSONSource>("route-ways")?.setData({
      type: "FeatureCollection",
      features: others.map((geometry) => lineFeature(geometry, "route-way")),
    });
    map.getSource<GeoJSONSource>("way-line")?.setData({
      type: "FeatureCollection",
      features: current ? [lineFeature(current, "way-line")] : [],
    });
    map.getSource<GeoJSONSource>("way-points")?.setData({
      type: "FeatureCollection",
      features: (current?.nodes ?? []).map((node) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: wayNodePosition(node) },
        properties: { nodeId: node.id, pending: movedWayNodes.has(node.id), elementType: "way-node" },
      })),
    });
  }

  /** Starts dragging a node of the currently open route way (issue #375) */
  function onWayNodeMouseDown(map: MapLibreMap, e: MapLayerMouseEvent) {
    const nodeId = e.features?.[0]?.properties?.nodeId as number | undefined;
    if (!wayNodesEditable || activePlacementMode || nodeId === undefined || e.originalEvent?.button !== 0) return;
    e.preventDefault();
    // Freeze the camera while the point is dragged, like the draggable markers do
    map.dragPan.disable();
    map.getCanvas().style.cursor = "grabbing";
    const onMove = (ev: MapMouseEvent) => {
      draggingWayNode = { nodeId, lon: ev.lngLat.lng, lat: ev.lngLat.lat };
      refreshWaySources(map);
    };
    map.on("mousemove", onMove);
    window.addEventListener(
      "mouseup",
      () => {
        map.off("mousemove", onMove);
        map.dragPan.enable();
        map.getCanvas().style.cursor = "";
        const drag = draggingWayNode;
        draggingWayNode = undefined;
        if (drag?.nodeId === nodeId) {
          const node = routeWaysData.flatMap((geometry) => geometry.nodes).find((n) => n.id === nodeId);
          if (node && currentOnWayNodeMove) currentOnWayNodeMove(node, { lat: drag.lat, lon: drag.lon });
          // The pending move is drawn by the effect watching the moved nodes
        } else {
          refreshWaySources(map);
        }
      },
      { once: true },
    );
  }

  /**
   * The editable feature's own point rendered as a draggable dot (issue #563): there is no
   * separate map pin, the point itself is the drag handle, styled like the map dots. The circle
   * of the selected ring around it stays the highlight.
   */
  function setMarkerPosition(coords: { lat: number; lon: number }, fill: string, stroke: string) {
    if (!shared) return;
    const map = shared.map;
    if (dragMarker) {
      dragMarker.setLngLat([coords.lon, coords.lat]);
      return;
    }
    const element = document.createElement("div");
    element.style.width = "14px";
    element.style.height = "14px";
    element.style.borderRadius = "50%";
    element.style.backgroundColor = fill;
    element.style.border = `1.5px solid ${stroke}`;
    element.style.cursor = "grab";
    dragMarker = new Marker({ element, draggable: true }).setLngLat([coords.lon, coords.lat]).addTo(map);

    // MapLibre only starts a marker drag once the pointer moves past the click tolerance, and
    // keeps the drag-pan handler active until then: the first pixels of the drag still pan the
    // map (issues #210 and #212). Freeze the camera as soon as the pointer goes down on the
    // marker instead, and restore it on release. `dragend` also restores it, covering releases
    // that happen outside of the marker element.
    element.addEventListener("pointerdown", () => map.dragPan.disable());
    element.addEventListener("pointerup", () => map.dragPan.enable());
    dragMarker.on("dragend", () => {
      map.dragPan.enable();
      if (currentOnmove) {
        const lngLat = dragMarker!.getLngLat();
        currentOnmove({ lat: lngLat.lat, lon: lngLat.lng });
      }
    });
  }

  /**
   * Pin dropped at the clicked location while a route or sector is being placed (issue #389): the
   * user does not care about the coordinates, the pin shows what will be created, and it can be
   * dragged to adjust the position (which reports back through the same onmapclick callback).
   * Only removed here: the pin is created lazily on the first placement click, since a Marker
   * without a position would sit at (0, 0).
   */
  function updatePlacementMarker() {
    if (!activePlacementMode) {
      placementMarker?.remove();
      placementMarker = undefined;
    }
  }

  /** Creates or moves the placement pin at the picked position */
  function placePlacementPin(map: MapLibreMap, position: { lat: number; lon: number }) {
    if (!placementMarker) {
      placementMarker = new Marker({ color: "#2563eb", draggable: true })
        .setLngLat([position.lon, position.lat])
        .addTo(map);
      const element = placementMarker.getElement();
      element.title = "Drag this pin to adjust the location";
      element.style.cursor = "grab";
      // Freeze the camera while the pin is dragged, like the other draggable markers
      element.addEventListener("pointerdown", () => map.dragPan.disable());
      element.addEventListener("pointerup", () => map.dragPan.enable());
      placementMarker.on("dragend", () => {
        map.dragPan.enable();
        const lngLat = placementMarker!.getLngLat();
        currentOnmapclick?.({ lat: lngLat.lat, lon: lngLat.lng });
      });
    } else {
      placementMarker.setLngLat([position.lon, position.lat]);
    }
  }

  function applyColorMode(map: MapLibreMap, mode: "grade" | "type" | "both") {
    if (!map.isStyleLoaded() || !map.getLayer("routes")) return;
    if (mode === "grade") {
      map.setPaintProperty("routes", "circle-color", ["get", "fillColor"]);
      map.setPaintProperty("routes", "circle-stroke-color", "#ffffff");
      map.setPaintProperty("routes", "circle-stroke-width", 1.5);
    } else if (mode === "type") {
      map.setPaintProperty("routes", "circle-color", ["get", "strokeColor"]);
      map.setPaintProperty("routes", "circle-stroke-color", "#ffffff");
      map.setPaintProperty("routes", "circle-stroke-width", 1.5);
    } else {
      map.setPaintProperty("routes", "circle-color", ["get", "fillColor"]);
      map.setPaintProperty("routes", "circle-stroke-color", ["get", "strokeColor"]);
      map.setPaintProperty("routes", "circle-stroke-width", [
        "interpolate",
        ["linear"],
        ["zoom"],
        8,
        1,
        14,
        1.5,
        17,
        2,
      ]);
    }
  }

  function setElementsSourceData(map: MapLibreMap) {
    const { clustered, other } = partitionMapElements(featureCache.values());
    map.getSource<GeoJSONSource>("climbing-elements")?.setData({ type: "FeatureCollection", features: other });
    map.getSource<GeoJSONSource>("route-clusters")?.setData({ type: "FeatureCollection", features: clustered });
  }

  // -------------------------------------------------------------------------------------------
  // Cluster pies and hover charts (issues #396)
  // -------------------------------------------------------------------------------------------

  /**
   * Registers the canvas icon of a cluster ("pie-<cluster_id>", issue #396) when the style asks
   * for it and the cluster is actually visible to a query: this covers re-placements (e.g. after
   * pruning, or after the camera moved). During the very first placement of a tile the cluster is
   * not queryable yet — neither from the source cache nor as a rendered feature (issue #472) — so
   * addClusterPieImages below adds the icon afterwards, which makes MapLibre reload the tile and
   * re-run the placement with its icon.
   */
  function addClusterPieImage(map: MapLibreMap, clusterId: number): boolean {
    const key = `pie-${clusterId}`;
    if (map.hasImage(key)) return true;
    const feature =
      map.querySourceFeatures("route-clusters").find((f) => f.properties?.cluster_id === clusterId) ??
      map.queryRenderedFeatures({ layers: ["clusters"] }).find((f) => f.properties?.cluster_id === clusterId);
    if (!feature) return false;
    const image = clusterPieImage(clusterPieCounts(feature.properties as Record<string, unknown>));
    if (!image) return false;
    map.addImage(key, image, { pixelRatio: PIE_PIXEL_RATIO });
    return true;
  }

  /** Adds the pie icon of every cluster held by the loaded source tiles (issues #396, #472) */
  function addClusterPieImages(map: MapLibreMap) {
    if (!map.getLayer("clusters")) return;
    for (const feature of map.querySourceFeatures("route-clusters")) {
      const clusterId = feature.properties?.cluster_id;
      if (clusterId === undefined || !feature.properties?.point_count) continue;
      addClusterPieImage(map, clusterId);
    }
  }

  /** Prunes the pie icons of the clusters that no loaded source tile holds anymore (issue #396) */
  function pruneClusterPies(map: MapLibreMap) {
    const current = new Set(
      map
        .querySourceFeatures("route-clusters")
        .filter((f) => f.properties?.cluster_id !== undefined)
        .map((f) => `pie-${f.properties?.cluster_id}`),
    );
    for (const key of map.listImages()) {
      if (key.startsWith("pie-") && !current.has(key)) map.removeImage(key);
    }
  }

  /** Hovered cluster preview: anchored at the cluster, with its aggregated type counts */
  let clusterPreview = $state.raw<{
    x: number;
    y: number;
    counts: Record<string, number>;
    stats: SectorStats | undefined;
    /** Slugs of the resolved clustered elements, for the click navigation (issue #532) */
    slugs: string[];
  }>();
  let hoveredClusterId: number | undefined;
  /** Request token of the async cluster stats computation, so stale results are dropped */
  let clusterStatsRequest = 0;
  /** Upper bound of leaves resolved for the hover charts: keeps the lookup cheap on huge clusters */
  const MAX_PREVIEW_LEAVES = 2000;
  /** Timer delaying the preview dismissal when the pointer leaves the cluster, so the preview
   * can be reached with the mouse before it closes (issue #532) */
  let previewHideTimer: ReturnType<typeof setTimeout> | undefined;

  function showClusterPreview(map: MapLibreMap, e: MapLayerMouseEvent) {
    const feature = e.features?.[0];
    const clusterId = feature?.properties?.cluster_id as number | undefined;
    if (!feature || clusterId === undefined) return;
    // Staying on the same cluster keeps the preview anchored where it opened
    if (clusterId === hoveredClusterId && clusterPreview) return;
    hoveredClusterId = clusterId;
    const container = map.getContainer();
    // The preview grows to the left of the hovered chart (issue #599): extending to the right
    // covered the next tiny chart of the cluster row. When there is no room on the left (chart
    // close to the left edge), it falls back to the right side.
    const PREVIEW_WIDTH = 288; // w-72
    const POPUP_MARGIN = 8;
    const rightX = Math.min(e.point.x + 16, container.clientWidth - PREVIEW_WIDTH - POPUP_MARGIN);
    const leftX = e.point.x - 16 - PREVIEW_WIDTH;
    clusterPreview = {
      x: Math.max(POPUP_MARGIN, leftX >= POPUP_MARGIN ? leftX : rightX),
      y: Math.max(POPUP_MARGIN, Math.min(e.point.y - 8, container.clientHeight - 96)),
      counts: clusterPieCounts(feature.properties as Record<string, unknown>),
      stats: undefined,
      slugs: [],
    };
    // The full "usual graphs" of the clustered elements (issue #396), computed from the local database
    const request = ++clusterStatsRequest;
    const source = map.getSource<GeoJSONSource>("route-clusters");
    const pointCount = Number(feature.properties?.point_count ?? 0);
    if (!source || !localDb.ready || pointCount <= 0) return;
    void source
      .getClusterLeaves(clusterId, Math.min(pointCount, MAX_PREVIEW_LEAVES), 0)
      .then((leaves) => {
        const slugs = [...new Set(leaves.map((f) => f.properties?.slug as string).filter((s): s is string => !!s))];
        if (slugs.length === 0) return;
        return localDb.getElements(slugs).then((elements) => {
          const features = Object.values(elements).filter(
            (d): d is OsmFeature => d.type === "node" || d.type === "way" || d.type === "relation",
          );
          const stats = computeSectorStats(features);
          if (request === clusterStatsRequest && clusterPreview) clusterPreview = { ...clusterPreview, stats, slugs };
        });
      })
      .catch(() => {});
  }

  /** The pointer moved onto the preview itself: keep it open (issue #532) */
  function cancelHideClusterPreview() {
    clearTimeout(previewHideTimer);
    previewHideTimer = undefined;
  }

  function hideClusterPreview() {
    cancelHideClusterPreview();
    hoveredClusterId = undefined;
    clusterStatsRequest++;
    clusterPreview = undefined;
  }

  /** Left the cluster without closing right away: the preview stays mouseable (issue #532) */
  function scheduleHideClusterPreview() {
    cancelHideClusterPreview();
    previewHideTimer = setTimeout(() => hideClusterPreview(), 300);
  }

  /** Deepest common ancestor of the slugs: the place all the clustered elements live in */
  function deepestCommonParent(slugs: string[]): string | undefined {
    const segments = slugs[0]!.split("/");
    for (const slug of slugs.slice(1)) {
      const parts = slug.split("/");
      while (segments.length > 0 && !segments.every((segment, index) => segment === parts[index])) segments.pop();
    }
    segments.pop();
    return segments.length > 0 ? segments.join("/") : undefined;
  }

  /** Clicking the preview navigates to the corresponding element, or to the deepest parent of
   * all the clustered elements when there is no single one (issue #532) */
  function openClusterTarget() {
    const slugs = clusterPreview?.slugs ?? [];
    hideClusterPreview();
    const target = slugs.length === 1 ? slugs[0] : slugs.length > 1 ? deepestCommonParent(slugs) : undefined;
    if (target) void goto(resolve("/world/[...slug]", { slug: target }));
  }

  /**
   * Flags cached features excluded by the active filters, so map layers fade them
   * out while keeping colors for matching elements (issue #215). Only the features whose flag
   * changed are rewritten, and the source is updated once.
   */
  function applySearchDimming(map: MapLibreMap) {
    const matches = dimMatches;
    let clusteredChanged = false;
    let otherChanged = false;
    for (const f of featureCache.values()) {
      const dimmed = matches !== undefined && !matches.has(f.properties.slug);
      if (Boolean(f.properties.dimmed) !== dimmed) {
        f.properties.dimmed = dimmed;
        if (isClusteredElement(f)) clusteredChanged = true;
        else otherChanged = true;
      }
    }
    const { clustered, other } = partitionMapElements(featureCache.values());
    // Each source is only re-pushed when one of its features changed: pushing the clustered route
    // source recomputes the clustering of every route, which is far too slow to do for nothing
    // (issue #279)
    if (clusteredChanged)
      map.getSource<GeoJSONSource>("route-clusters")?.setData({ type: "FeatureCollection", features: clustered });
    if (otherChanged)
      map.getSource<GeoJSONSource>("climbing-elements")?.setData({ type: "FeatureCollection", features: other });
  }

  /** Adds the climbing source and layers to the current style. Safe to call again after a style switch. */
  function setupStyleLayers(map: MapLibreMap) {
    addTerrainSource(map);
    // Hide basemap climbing POIs so vector tiles do not duplicate or conflict with our data
    for (const layer of map.getStyle().layers || []) {
      const l = layer as { id: string; "source-layer"?: string; filter?: any[] };
      if (l["source-layer"] === "poi") {
        const filter = Array.isArray(l.filter) ? l.filter : ["all"];
        map.setFilter(l.id, [
          "all",
          filter,
          ["!=", ["get", "class"], "sport"],
          ["!=", ["get", "subclass"], "climbing"],
        ] as any);
      }
    }

    if (!map.getSource("climbing-elements")) {
      map.addSource("climbing-elements", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        tolerance: 0.5,
      });
    }
    if (!map.getSource("route-clusters")) {
      // Cluster point markers for routes, empty areas/sectors, and gyms (issues #196, #319).
      // Above clusterMaxZoom every marker shows individually. clusterProperties aggregates the
      // climb-type counts of every cluster, feeding the pie chart icons (issue #396).
      map.addSource("route-clusters", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterRadius: 60,
        clusterMaxZoom: 13,
        clusterProperties: CLUSTER_COUNT_PROPERTIES,
        tolerance: 0.5,
      });
    }
    if (!map.getSource("cliff-points")) {
      map.addSource("cliff-points", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    if (!map.getSource("cliff-edit-nodes")) {
      // Nodes of the visible cliff ways, selectable and draggable while editing (issue #536)
      map.addSource("cliff-edit-nodes", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    if (!map.getSource("cliff-selected")) {
      // Highlighted line of the cliff way being edited (issue #473)
      map.addSource("cliff-selected", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    if (!map.getSource("sent-checks")) {
      // Checkmarks inside the circles of the routes that have been sent (issue #567): attempts
      // show a dashed check. The icons are drawn on a canvas like the cluster pies (issue #396).
      map.addSource("sent-checks", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addImage("check", sentCheckImage(false));
      map.addImage("check-dashed", sentCheckImage(true));
      map.addLayer({
        id: "sent-checks",
        type: "symbol",
        source: "sent-checks",
        minzoom: 11,
        layout: {
          "icon-image": ["case", ["get", "attempt"], "check-dashed", "check"],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
    }
    if (!map.getSource("drawing")) {
      // In-progress cliff line or boulder polygon being drawn from clicked points (issue #473)
      map.addSource("drawing", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    if (!map.getSource("route-line")) {
      map.addSource("route-line", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    if (!map.getSource("way-line")) {
      // Geometry of the way mapped as the currently open route (issue #280)
      map.addSource("way-line", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    if (!map.getSource("route-ways")) {
      // Lines of the route ways around the current view, fetched live from the OSM API (issue #375)
      map.addSource("route-ways", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    if (!map.getSource("way-points")) {
      // Nodes of the currently open route way, draggable when editing (issue #375)
      map.addSource("way-points", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }

    for (const layer of [...CLIMBING_LAYERS, ...DRAWING_LAYERS]) {
      if (!map.getLayer(layer.id)) {
        map.addLayer(layer);
      }
    }

    applyColorMode(map, sharedColorMode);
    applyHighlightFilters(map, activeHighlightSlug);
  }

  /** Current "Add" state, synced from the LocationMap instance to the control */
  type AddKind = "route" | "crag" | "boulder" | "cliff";
  let addFeaturesState:
    | { kinds: AddKind[]; active: AddKind | null; start: (kind: AddKind) => void }
    | undefined;
  const ADD_KIND_LABELS: Record<AddKind, string> = { route: "Route", crag: "Crag", boulder: "Boulder", cliff: "Cliff" };

  /**
   * "Add" control, grouped with the other map commands in the top-right control cluster: opens a
   * menu to pick what to add — a route, a crag, a boulder polygon or a cliff line (issue #473).
   */
  class AddFeaturesControl implements IControl {
    private container: HTMLDivElement | undefined;
    private button: HTMLButtonElement | undefined;
    private menu: HTMLDivElement | undefined;

    /** Clicks outside the control dismiss the menu, like any other popup (issue #582) */
    private dismiss = (event: PointerEvent) => {
      if (this.container && !this.container.contains(event.target as Node)) this.menu?.classList.add("hidden");
    };

    onAdd() {
      const container = document.createElement("div");
      container.className = "maplibregl-ctrl map-add-ctrl";
      const button = document.createElement("button");
      button.type = "button";
      button.title = "Add a route, crag, boulder or cliff";
      button.setAttribute("aria-label", "Add");
      button.setAttribute("aria-haspopup", "true");
      // Styled after the MapLibre controls, which stay white in every color mode
      button.className =
        "flex h-[29px] w-[29px] cursor-pointer items-center justify-center overflow-hidden rounded-md border border-black/10 bg-white text-slate-800 shadow-[0_0_0_2px_rgba(0,0,0,0.1)] transition-colors hover:bg-slate-100 sm:w-auto sm:px-2";
      button.innerHTML =
        '<span class="icon-[lucide--map-pin-plus] size-5 shrink-0 sm:hidden" aria-hidden="true"></span>' +
        '<span class="hidden text-[13px] font-medium sm:inline">Add</span>';
      button.onclick = () => this.menu?.classList.toggle("hidden");
      const menu = document.createElement("div");
      menu.className = "map-add-menu hidden";
      menu.setAttribute("role", "menu");
      container.appendChild(button);
      container.appendChild(menu);
      this.container = container;
      this.button = button;
      this.menu = menu;
      document.addEventListener("pointerdown", this.dismiss, true);
      return container;
    }

    onRemove() {
      document.removeEventListener("pointerdown", this.dismiss, true);
      this.container?.remove();
      this.container = this.button = this.menu = undefined;
    }

    /** Shows the button only while adding is possible, and rebuilds the menu entries */
    update() {
      if (!this.container || !this.menu) return;
      this.container.hidden = !addFeaturesState;
      this.button?.setAttribute("aria-checked", String(addFeaturesState?.active != null));
      // Cliffs and boulders can only be drawn where the cliffs are actually shown: their nodes
      // and lines must be visible to draw consistent geometry (issue #536)
      const cliffsShown =
        cliffLayerEnabled && !!shared?.map && shared.map.getZoom() >= CLIFFS_MIN_ZOOM && cliffs.length > 0;
      this.menu.replaceChildren();
      for (const kind of addFeaturesState?.kinds ?? []) {
        const item = document.createElement("button");
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.textContent = ADD_KIND_LABELS[kind];
        if (addFeaturesState?.active === kind) item.classList.add("active");
        if ((kind === "cliff" || kind === "boulder") && !cliffsShown) {
          item.disabled = true;
          item.title = "Zoom in until the cliffs of the region are shown";
        }
        item.onclick = () => {
          this.menu?.classList.add("hidden");
          addFeaturesState?.start(kind);
        };
        this.menu.appendChild(item);
      }
    }
  }

  let addFeaturesControl = new AddFeaturesControl();

  function syncAddFeaturesControl() {
    addFeaturesControl.update();
  }

  /** Collapsible legend, grouped with the other map commands in the top-right control cluster */
  class LegendControl implements IControl {
    private container: HTMLDivElement | undefined;
    private instance: ReturnType<typeof mount> | undefined;

    onAdd() {
      const container = document.createElement("div");
      container.className = "maplibregl-ctrl map-legend-ctrl";
      this.instance = mount(MapLegend, {
        target: container,
        props: { onColorMode: setSharedColorMode, onElementTypeVisibility: setSharedElementTypeVisibility },
      });
      this.container = container;
      return container;
    }

    onRemove() {
      if (this.instance) unmount(this.instance as never);
      this.instance = undefined;
      this.container?.remove();
      this.container = undefined;
    }
  }

  let legendControl = new LegendControl();

  /** Applies the legend element-type visibility toggles to the shared map (issue #173) */
  function setSharedElementTypeVisibility(hiddenTypes: string[]) {
    if (!shared?.map) return;
    applyElementTypeVisibility(shared.map, new Set(hiddenTypes));
  }

  function applyHighlightFilters(map: MapLibreMap, slug: string) {
    const cleanSlug = slug.replace(/^world\//, "");
    const companion = companionLookup[cleanSlug] ?? companionLookup[slug] ?? "";
    const slugLiterals = [slug, cleanSlug, `world/${cleanSlug}`];
    if (companion) slugLiterals.push(companion);
    const selectionLiterals = activeSelectionSlugs.flatMap((s) => {
      const parts = [s, companionLookup[s]];
      return parts.filter((p): p is string => !!p);
    });
    if (map.getLayer("selected-ring")) {
      map.setFilter("selected-ring", [
        "all",
        ["==", ["geometry-type"], "Point"],
        ["!=", ["get", "elementType"], "sector"],
        [
          "any",
          ["in", ["get", "slug"], ["literal", slugLiterals]],
          ["in", ["get", "slug"], ["literal", selectionLiterals]],
        ],
      ]);
    }
    if (map.getLayer("selected-ring-routes")) {
      // Same highlight for routes, which live on the clustered route source (issue #196)
      map.setFilter("selected-ring-routes", [
        "all",
        ["==", ["geometry-type"], "Point"],
        ["!", ["has", "point_count"]],
        [
          "any",
          ["in", ["get", "slug"], ["literal", slugLiterals]],
          ["in", ["get", "slug"], ["literal", selectionLiterals]],
        ],
      ]);
    }
    if (map.getLayer("selected-sector")) {
      map.setFilter("selected-sector", [
        "all",
        ["==", ["get", "elementType"], "sector"],
        ["in", ["get", "slug"], ["literal", [slug, cleanSlug, `world/${cleanSlug}`]]],
      ]);
    }
    if (map.getLayer("selected-cliff")) {
      map.setFilter("selected-cliff", [
        "all",
        ["==", ["get", "elementType"], "cliff"],
        ["in", ["get", "slug"], ["literal", [slug, cleanSlug, `world/${cleanSlug}`]]],
      ]);
    }
    if (map.getLayer("selected-cliff-label")) {
      map.setFilter("selected-cliff-label", [
        "all",
        ["==", ["get", "elementType"], "cliff"],
        ["in", ["get", "slug"], ["literal", [slug, cleanSlug, `world/${cleanSlug}`]]],
      ]);
    }
    if (map.getLayer("selected-sector-label")) {
      map.setFilter("selected-sector-label", [
        "all",
        ["==", ["get", "elementType"], "sector"],
        ["in", ["get", "slug"], ["literal", [slug, cleanSlug, `world/${cleanSlug}`]]],
      ]);
    }
  }

  function updateActiveHighlight(slug: string) {
    activeHighlightSlug = slug;
    if (shared?.map) applyHighlightFilters(shared.map, slug);
  }

  // -------------------------------------------------------------------------------------------
  // Viewport-scoped element loading (issue #518): the map only holds the features of the current
  // viewport (plus a margin) until the camera spans the world, where clustering needs the whole
  // (worker-memoized) collection anyway. The loaded region is tracked so panning inside it does
  // not re-query, and features left far behind are pruned from the cache.
  // -------------------------------------------------------------------------------------------

  interface LoadBbox {
    minLat: number;
    minLon: number;
    maxLat: number;
    maxLon: number;
  }

  /** Degree spans above which the whole memoized collection is loaded instead of a viewport query */
  const FULL_LOAD_LON_SPAN = 120;
  const FULL_LOAD_LAT_SPAN = 60;

  function mapBounds(map: MapLibreMap): LoadBbox {
    const bounds = map.getBounds();
    return { minLat: bounds.getSouth(), minLon: bounds.getWest(), maxLat: bounds.getNorth(), maxLon: bounds.getEast() };
  }

  function expandBbox(bbox: LoadBbox, factor: number): LoadBbox {
    const latSpan = (bbox.maxLat - bbox.minLat) * factor;
    const lonSpan = (bbox.maxLon - bbox.minLon) * factor;
    return {
      minLat: Math.max(-85, bbox.minLat - latSpan),
      maxLat: Math.min(85, bbox.maxLat + latSpan),
      minLon: Math.max(-180, bbox.minLon - lonSpan),
      maxLon: Math.min(180, bbox.maxLon + lonSpan),
    };
  }

  function bboxCovers(outer: LoadBbox, inner: LoadBbox): boolean {
    return (
      inner.minLat >= outer.minLat &&
      inner.maxLat <= outer.maxLat &&
      inner.minLon >= outer.minLon &&
      inner.maxLon <= outer.maxLon
    );
  }

  /** First coordinate of a feature, close enough to its queried position for cache pruning */
  function featurePosition(feature: MapElementFeature): [number, number] | undefined {
    if (feature.geometry.type === "Point") return feature.geometry.coordinates as [number, number];
    return (feature.geometry.coordinates as [number, number][])[0];
  }

  let viewportSeq = 0;
  /** Region covered by the feature cache: a viewport query fully inside it is skipped */
  let loadedBbox: LoadBbox | undefined;
  /** True once the cache holds the full memoized collection (kept until a reload) */
  let fullCollectionLoaded = false;

  function cacheMapElements(features: MapElementFeature[]) {
    for (const feature of features) {
      feature.properties.href = resolve("/world/[...slug]", { slug: feature.properties.slug });
      loadedSlugs.add(feature.properties.slug);
      featureCache.set(feature.properties.slug, feature);
    }
  }

  function pruneMapElements(keep: LoadBbox) {
    for (const [slug, feature] of featureCache) {
      // Local creations are few and must survive panning: syncLocalNodes would not re-add them
      if (localMapSlugs.has(slug)) continue;
      const position = featurePosition(feature);
      if (
        !position ||
        position[1] < keep.minLat ||
        position[1] > keep.maxLat ||
        position[0] < keep.minLon ||
        position[0] > keep.maxLon
      ) {
        featureCache.delete(slug);
        loadedSlugs.delete(slug);
      }
    }
  }

  /** Top-level points give the world map something to show before the full features are loaded */
  function showTopLevelPoints(map: MapLibreMap, points: TopLevelPoint[]) {
    cacheMapElements(
      points.map((point) => ({
        type: "Feature" as const,
        geometry: { type: "Point", coordinates: [point.lon, point.lat] },
        properties: {
          slug: point.slug,
          name: point.name ?? "Unnamed",
          elementType: "area" as const,
          fillColor: FEATURE_COLORS.area.fill,
          strokeColor: FEATURE_COLORS.area.stroke,
          href: resolve("/world/[...slug]", { slug: point.slug }),
        },
      })),
    );
    setElementsSourceData(map);
    applySearchDimming(map);
  }

  async function loadMapElements(map: MapLibreMap): Promise<void> {
    // A camera flight is on the way (moveToTarget): load the viewport it lands on, not the
    // world view it starts from
    if (map.isMoving()) {
      map.once("moveend", () => void loadMapElements(map));
      return;
    }
    if (!allElementsLoaded && featureCache.size === 0) {
      const points = await dataClient.getTopLevelPoints();
      if (!allElementsLoaded && featureCache.size === 0 && points.length > 0) showTopLevelPoints(map, points);
    }
    if (!localDb.ready) return;
    const seq = ++viewportSeq;
    const view = mapBounds(map);
    const full = view.maxLon - view.minLon >= FULL_LOAD_LON_SPAN || view.maxLat - view.minLat >= FULL_LOAD_LAT_SPAN;
    if (full && fullCollectionLoaded) {
      allElementsLoaded = true;
      return;
    }
    // A generous margin around the visible area: panning within the already-loaded region
    // neither re-queries the database nor re-pushes the sources
    const queryBbox = expandBbox(view, 2);
    if (!full && loadedBbox && bboxCovers(loadedBbox, queryBbox)) {
      allElementsLoaded = true;
      return;
    }
    const data = full ? await localDb.getMapElements() : await localDb.getMapElements(queryBbox);
    // A newer load (the camera kept moving) supersedes this one
    if (seq !== viewportSeq) return;
    if (full) {
      featureCache.clear();
      loadedSlugs.clear();
      cacheMapElements(data.features);
      // Local creations were cleared with the cache: push them back
      syncLocalNodes(map);
      loadedBbox = undefined;
      fullCollectionLoaded = true;
    } else {
      cacheMapElements(data.features);
      pruneMapElements(expandBbox(view, 4));
      loadedBbox = queryBbox;
      fullCollectionLoaded = false;
    }
    setElementsSourceData(map);
    allElementsLoaded = true;
    applySearchDimming(map);
  }

  /**
   * Pushes the locally created elements (routes, sectors, cliffs, …) into the map cache: the map
   * may not have been mounted when they were created (e.g. from the logbook "Add to OSM" dialog),
   * and loadMapElements skips everything once allElementsLoaded, so they would never show up
   * until a reload (issue #389).
   */
  /** Slugs pushed into the map cache from the data client's local creations: they are pruned when
   * the creation is undone, since the cache would otherwise keep drawing the ghost (issue #474) */
  const localMapSlugs = new Set<string>();

  function syncLocalNodes(map: MapLibreMap) {
    for (const [slug, node] of dataClient.getLocalNodes()) {
      if (localMapSlugs.has(slug)) continue;
      const feature = node.feature;
      if (feature.type === "geographic") continue;
      localMapSlugs.add(slug);
      if (loadedSlugs.has(slug)) continue;
      updateOrAddElement(map, slug, feature as OsmFeature, getFallbackCoordinates(slug));
    }
    // Also prune ghosts of creations undone while this map was not mounted: the caches are
    // module-level and survive across pages
    pruneRemovedLocalNodes(map);
  }

  /** Removes undone local creations from the map cache: the undo unregisters them from the data
   * client, but the cache loaded earlier kept drawing them until a reload (issue #474 feedback) */
  function pruneRemovedLocalNodes(map: MapLibreMap) {
    let pruned = false;
    for (const slug of [...localMapSlugs]) {
      if (dataClient.getLocalNodeBySlug(slug)) continue;
      localMapSlugs.delete(slug);
      if (featureCache.delete(slug)) {
        loadedSlugs.delete(slug);
        pruned = true;
      }
    }
    if (pruned) {
      setElementsSourceData(map);
    }
  }

  /**
   * Feeds the children of the visited place (already fetched by the page) into the map cache in
   * one shot: the map then shows the crags and routes of the current place instantly, before the
   * whole dataset is downloaded and at any dataset state (issue #521). Later viewport queries
   * simply overwrite the same slugs. Children that disappear from the tree (deleted or moved
   * away, issue #537) are pruned from the map right away.
   */
  /** Slugs each visited place fed into the map cache, so its ghosts can be pruned (issue #537) */
  const fedSlugsByPlace = new Map<string, Set<string>>();

  function feedPageElements(map: MapLibreMap, place: string, children: Record<string, OsmFeature | GeographicFolderElement>) {
    const fed = fedSlugsByPlace.get(place) ?? new Set<string>();
    fedSlugsByPlace.set(place, fed);
    let added = false;
    for (const fedSlug of fed) {
      if (fedSlug in children) continue;
      fed.delete(fedSlug);
      if (featureCache.delete(fedSlug)) {
        loadedSlugs.delete(fedSlug);
        added = true;
      }
    }
    for (const [slug, feature] of Object.entries(children)) {
      if (feature.type === "geographic") continue;
      fed.add(slug);
      if (loadedSlugs.has(slug)) continue;
      const element = featureToMapElement(slug, feature as OsmFeature, getFallbackCoordinates(slug));
      if (!element) continue;
      element.properties.dimmed = dimMatches !== undefined && !dimMatches.has(slug);
      featureCache.set(slug, element);
      loadedSlugs.add(slug);
      added = true;
    }
    if (added) {
      setElementsSourceData(map);
      applySearchDimming(map);
    }
  }

  function updateOrAddElement(
    map: MapLibreMap,
    slug: string,
    feature: OsmFeature,
    fallbackCoords?: { lat: number; lon: number },
  ) {
    const existingFeature = featureCache.get(slug);
    if (existingFeature && existingFeature.properties.elementType === "sector") {
      // Do not overwrite an existing sector contour with an area point!
      if (feature.tags?.name) {
        existingFeature.properties.name = feature.tags.name;
        setElementsSourceData(map);
      }
      return;
    }
    const element = featureToMapElement(slug, feature, fallbackCoords);
    if (!element) return;
    // Keep the dimming state consistent when an element is downloaded or updated mid-search
    element.properties.dimmed = dimMatches !== undefined && !dimMatches.has(slug);
    featureCache.set(slug, element);
    loadedSlugs.add(slug);
    setElementsSourceData(map);
  }

  function updateElementCoordinates(map: MapLibreMap, slug: string, coords: { lat: number; lon: number }) {
    const existing = featureCache.get(slug);
    if (existing && existing.geometry.type === "Point") {
      const [curLon, curLat] = existing.geometry.coordinates;
      if (curLon !== coords.lon || curLat !== coords.lat) {
        existing.geometry.coordinates = [coords.lon, coords.lat];
        setElementsSourceData(map);
      }
    }
  }

  type LassoPoint = { x: number; y: number };

  /** Coordinates of every vertex of a rendered feature line or polygon, for the lasso hit test */
  function featureLineCoordinates(geometry: GeoJSON.Geometry): [number, number][] {
    if (geometry.type === "LineString") return geometry.coordinates as [number, number][];
    if (geometry.type === "MultiLineString") return geometry.coordinates.flat() as [number, number][];
    if (geometry.type === "Point") return [geometry.coordinates as [number, number]];
    if (geometry.type === "Polygon") return (geometry.coordinates[0] ?? []) as [number, number][];
    return [];
  }

  /** Even-odd ray casting against the closed freehand lasso */
  function pointInPolygon(point: LassoPoint, polygon: LassoPoint[]) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const a = polygon[i]!;
      const b = polygon[j]!;
      if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x)
        inside = !inside;
    }
    return inside;
  }

  /** True when any route segment crosses a lasso edge, so routes poking through the shape are caught too */
  function lineCrossesPolygon(points: LassoPoint[], polygon: LassoPoint[]) {
    const cross = (o: LassoPoint, p: LassoPoint, q: LassoPoint) =>
      (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
    for (let i = 1; i < points.length; i++) {
      for (let j = 1; j < polygon.length; j++) {
        const a = points[i - 1]!;
        const b = points[i]!;
        const c = polygon[j - 1]!;
        const d = polygon[j]!;
        if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
      }
    }
    return false;
  }

  /** Shift+drag draws a freehand lasso and selects every route inside or crossing it, like the sidebar selection */
  function setupLasso(map: MapLibreMap) {
    let overlay: SVGSVGElement | undefined;
    let path: SVGPathElement | undefined;
    let trace: LassoPoint[] | undefined;

    function endLasso() {
      overlay?.remove();
      overlay = path = undefined;
      trace = undefined;
      map.getCanvas().style.cursor = "";
    }

    function updateTrace(point: LassoPoint) {
      if (!trace || !path) return;
      const last = trace.at(-1);
      // Skip points closer than 2px: keeps the SVG path and the hit-test polygon small
      if (last && Math.hypot(point.x - last.x, point.y - last.y) < 2) return;
      trace.push(point);
      path.setAttribute("d", `M${trace.map((p) => `${Math.round(p.x)} ${Math.round(p.y)}`).join("L")}`);
    }

    map.on("mousedown", (e) => {
      if (activePlacementMode || activeDrawMode || heatmapSelecting || !e.originalEvent.shiftKey || e.originalEvent.button !== 0 || trace)
        return;
      // Without the default box zoom, shift+drag would pan the map: freeze it while selecting
      e.preventDefault();
      suppressNextClick = true;
      trace = [e.point];
      overlay = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      overlay.classList.add("map-lasso-overlay");
      path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.classList.add("map-lasso");
      overlay.appendChild(path);
      map.getContainer().appendChild(overlay);
    });

    map.on("mousemove", (e) => {
      if (trace) updateTrace(e.point);
    });

    map.on("mouseup", (e) => {
      if (!trace) return;
      updateTrace(e.point);
      const polygon = trace;
      endLasso();
      const slugs = new Set<string>();
      // Every mapped element with a position is selectable (issue #442): routes, areas, sectors,
      // gyms and cliffs. Clusters (issue #196) are expanded to their leaves, tested individually.
      const rendered = [
        ...map.queryRenderedFeatures({ layers: ["routes", "areas", "gyms", "sectors-fill"] }),
        ...map.queryRenderedFeatures({ layers: ["clusters"] }),
      ];
      const leafPromises: Promise<void>[] = [];
      const leafHit = (leaf: MapElementFeature) => {
        const points = featureLineCoordinates(leaf.geometry).map((c) => map.project(c));
        if (points.some((p) => pointInPolygon(p, polygon)) || lineCrossesPolygon(points, polygon)) return true;
        // Polygons enclosing their children (issue #444): a lasso drawn entirely inside the
        // polygon has no vertex inside it, so test the other way around too
        if (leaf.geometry.type === "Polygon") {
          return polygon.some((p) => pointInPolygon(p, points as LassoPoint[]));
        }
        return false;
      };
      for (const feature of rendered) {
        const clusterId = feature.properties?.cluster_id as number | undefined;
        if (clusterId !== undefined) {
          const source = map.getSource<GeoJSONSource>("route-clusters");
          if (!source) continue;
          const count = Number(feature.properties?.point_count ?? 0);
          if (count <= 0) continue;
          leafPromises.push(
            source
              .getClusterLeaves(clusterId, count, 0)
              .then((leaves) => {
                for (const leaf of leaves as unknown as MapElementFeature[]) {
                  if (leafHit(leaf)) {
                    const slug = leaf.properties?.slug;
                    if (typeof slug === "string") slugs.add(slug);
                  }
                }
              })
              .catch(() => {}),
          );
          continue;
        }
        if (leafHit(feature as unknown as MapElementFeature)) {
          const slug = feature.properties?.slug;
          if (typeof slug === "string") slugs.add(slug);
        }
      }
      // The click event fires right after mouseup: swallow it so it does not navigate
      setTimeout(() => (suppressNextClick = false), 0);
      void Promise.all(leafPromises).then(() => {
        if (slugs.size > 0) lassoSelect?.([...slugs]);
      });
    });

    // Right-clicking a selected route opens the same bulk context menu as the sidebar selection.
    // Right-drag rotates the 3D view: the menu only opens for a click without movement
    // and only when the click lands on one of the selected routes.
    let contextMenuStart: { x: number; y: number } | undefined;

    map.on("mousedown", (e) => {
      if (e.originalEvent.button === 2) contextMenuStart = { x: e.point.x, y: e.point.y };
    });

    // The map never shows the browser menu: the bulk menu is dispatched on mouseup below
    map.getCanvas().addEventListener("contextmenu", (e) => e.preventDefault());

    map.on("mouseup", (e) => {
      if (e.originalEvent.button !== 2 || !contextMenuStart) return;
      const moved = Math.hypot(e.point.x - contextMenuStart.x, e.point.y - contextMenuStart.y);
      contextMenuStart = undefined;
      if (moved > 3 || activeSelectionSlugs.length === 0) return;
      const onSelected = map
        .queryRenderedFeatures(e.point, { layers: ["routes", "selected-ring", "route-labels"] })
        .some((f) => typeof f.properties?.slug === "string" && activeSelectionSlugs.includes(f.properties.slug));
      if (!onSelected) return;
      const tree = document.querySelector<HTMLDivElement>('[role="tree"]');
      if (!tree) return;
      tree.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: e.originalEvent.clientX,
          clientY: e.originalEvent.clientY,
        }),
      );
    });
  }

  export function getSharedMap() {
    if (shared) return shared;
    const element = document.createElement("div");
    element.className = "size-full location-map-host";
    const map = new MapLibreMap({
      container: element,
      style: VECTOR_STYLE,
      center: [0, 30],
      zoom: 1.5,
      maxZoom: 22,
      maxTileCacheSize: 200,
      attributionControl: { compact: true },
    });
    if (typeof window !== "undefined") (window as any).__maplibre = map;
    // The compass doubles as a north arrow (issue #213): always visible in 3D, and whenever the
    // map is rotated so north is not up. `map-3d` is toggled by the terrain control above.
    const syncRotated = () => element.classList.toggle("map-rotated", map.getBearing() !== 0);
    map.on("rotate", syncRotated);
    syncRotated();
    map.addControl(new NavigationControl({ visualizePitch: true }), "top-right");
    map.addControl(new GeolocateControl({ positionOptions: { enableHighAccuracy: true } }), "top-right");
    map.addControl(new TerrainControl({ source: "terrain" }), "top-right");
    // The relief button toggles 3D terrain: explain how to rotate the view once it is on (issue #213)
    const terrainButton = element.querySelector<HTMLButtonElement>(".maplibregl-ctrl-terrain");
    if (terrainButton) {
      terrainButton.title =
        "Toggle 3D terrain. With terrain on, drag with the right mouse button (or two fingers on a trackpad) to rotate the view.";
    }
    map.addControl(legendControl, "top-right");
    // Below the legend in the control stack (issue #473 feedback)
    map.addControl(addFeaturesControl, "top-right");
    map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
    // Shift+drag draws a selection lasso instead of the default box zoom
    map.boxZoom.disable();

    map.on("load", () => {
      setupStyleLayers(map);
      setupLasso(map);

      const popup = new Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 8,
        className: "location-map-popup",
      });

      const interactiveLayers = [
        "route-labels",
        "routes",
        "selected-ring",
        "cliffs",
        "areas",
        "gyms",
        "selected-sector-label",
        "selected-sector",
        "sectors-label",
        // The sector fill stays interactive last (issues #444, #535): clicking a crag polygon
        // now selects the sector, while a click that also hits a child still selects the child
        // first (routes, labels and markers are matched before the fill)
        "sectors-fill",
      ];

      const CLIFF_HIT_LAYERS = ["cliff-points", "cliff-ways", "cliff-areas"];

      map.on("mousemove", (e) => {
        if (activePlacementMode || activeDrawMode || heatmapSelecting) {
          map.getCanvas().style.cursor = "crosshair";
          popup.remove();
          return;
        }
        // Cliff points and ways of the selected crag (issues #55, #246) hover like the other elements
        const cliffFeature = cliffLayerEnabled
          ? map.queryRenderedFeatures(e.point, { layers: CLIFF_HIT_LAYERS })[0]
          : undefined;
        // Dimmed features (excluded by the active search filters) are non-interactive: no popup (issue #219)
        const features = map.queryRenderedFeatures(e.point, { layers: interactiveLayers });
        const feature = cliffFeature ?? features.find((f) => !f.properties?.dimmed);
        if (!feature) {
          // Nodes of the open route way grab the cursor when they can be dragged (issue #375)
          const wayNode = wayNodesEditable
            ? map.queryRenderedFeatures(e.point, { layers: ["way-points"] })[0]
            : undefined;
          map.getCanvas().style.cursor = wayNode ? "grab" : "";
          if (!wayNode) popup.remove();
          return;
        }
        map.getCanvas().style.cursor = "pointer";
        if (cliffFeature) {
          popup
            .setLngLat(e.lngLat)
            .setHTML(cliffPopupHtml(cliffFeature.properties as { ref?: string; name?: string; pending?: boolean }))
            .addTo(map);
          return;
        }
        const props = feature.properties as MapElementFeature["properties"];
        popup.setLngLat(e.lngLat).setHTML(formatPopupHtml(props)).addTo(map);
      });

      map.getCanvas().addEventListener("mouseleave", () => {
        map.getCanvas().style.cursor = "";
        popup.remove();
      });

      // Clicking a cluster expands it instead of navigating (issue #196)
      map.on("click", "clusters", (e) => {
        const feature = e.features?.[0];
        const clusterId = feature?.properties?.cluster_id as number | undefined;
        const source = map.getSource<GeoJSONSource>("route-clusters");
        if (!feature || clusterId === undefined || !source) return;
        void source
          .getClusterExpansionZoom(clusterId)
          .then((zoom) => {
            const coords = (feature.geometry as GeoJSON.Point).coordinates as [number, number];
            map.easeTo({ center: coords, zoom: Math.min(zoom + 0.5, 18), duration: 500 });
          })
          .catch(() => {});
      });

      // Hovering a cluster shows its composition: the pie legend right away, and the usual
      // graphs once the clustered elements are resolved (issue #396). Leaving the cluster only
      // schedules the dismissal, so the preview can be reached with the mouse (issue #532)
      map.on("mouseenter", "clusters", (e) => {
        map.getCanvas().style.cursor = "pointer";
        cancelHideClusterPreview();
        showClusterPreview(map, e);
      });
      map.on("mousemove", "clusters", (e) => showClusterPreview(map, e));
      map.on("mouseleave", "clusters", () => {
        map.getCanvas().style.cursor = "";
        scheduleHideClusterPreview();
      });
      // Moving the map shifts the clusters under the cursor: close the preview
      map.on("movestart", () => hideClusterPreview());

      // Pie icons: resolved on demand when the cluster is queryable, and added for every cluster
      // of the loaded source tiles whenever they change — a placement that ran before its icon
      // existed is re-run by MapLibre once the image is added (issue #472). A missing image whose
      // tile is not queryable yet is retried on every source update (issue #522): the resolver
      // must stay synchronous, so the retry happens from the sourcedata/moveend handlers.
      const pendingPies = new Set<number>();
      map.setMissingStyleImageResolver((id) => {
        const clusterId = /^pie-(\d+)$/.exec(id)?.[1];
        if (clusterId === undefined) return;
        if (!addClusterPieImage(map, Number(clusterId))) pendingPies.add(Number(clusterId));
      });
      map.on("sourcedata", (e) => {
        if (e.sourceId !== "route-clusters") return;
        addClusterPieImages(map);
        for (const clusterId of [...pendingPies]) {
          if (addClusterPieImage(map, clusterId)) pendingPies.delete(clusterId);
        }
      });
      map.on("moveend", () => {
        addClusterPieImages(map);
        pruneClusterPies(map);
        // Drop the retries of clusters no longer held by any loaded tile
        const loaded = new Set(
          map
            .querySourceFeatures("route-clusters")
            .map((f) => f.properties?.cluster_id as number | undefined)
            .filter((id) => id !== undefined),
        );
        for (const clusterId of [...pendingPies]) {
          if (!loaded.has(clusterId)) pendingPies.delete(clusterId);
        }
      });

      map.on("click", (e) => {
        if (suppressNextClick) {
          suppressNextClick = false;
          return;
        }
        // A plain click on the map dismisses the hovered cluster preview (issue #532)
        hideClusterPreview();
        if (activePlacementMode && currentOnmapclick) {
          const position = { lat: e.lngLat.lat, lon: e.lngLat.lng };
          placePlacementPin(map, position);
          currentOnmapclick(position);
          return;
        }
        // While a cliff line or boulder polygon is being drawn, every click adds a point (issue #473)
        if (activeDrawMode && currentOnDrawPoint) {
          currentOnDrawPoint({ lat: e.lngLat.lat, lon: e.lngLat.lng });
          return;
        }
        // Cluster clicks are handled by the layer handler above (issue #196)
        if (map.getLayer("clusters") && map.queryRenderedFeatures(e.point, { layers: ["clusters"] }).length > 0) {
          return;
        }
        // Clicking a cliff point or way shows its popup, or selects it for editing (issues #55, #246, #473)
        const cliffHit = cliffLayerEnabled
          ? map.queryRenderedFeatures(e.point, { layers: CLIFF_HIT_LAYERS })[0]
          : undefined;
        // Clicking a cliff way node selects that node: the toolbar then offers to split the way
        // there or to delete the node (issue #536). The generic cliff branch below would reset
        // the node selection, so the node layer is handled on its own.
        if (
          cliffEditingEnabled &&
          map.getLayer("cliff-edit-nodes") &&
          map.queryRenderedFeatures(e.point, { layers: ["cliff-edit-nodes"] }).length > 0
        ) {
          return;
        }
        if (cliffHit) {
          const ref = cliffHit.properties?.ref as string | undefined;
          if (cliffEditingEnabled && ref) {
            popup.remove();
            // Clicking a cliff makes it the one being edited; clicking another cliff switches,
            // and nothing navigates while editing (issue #536)
            if (cliffSelection.key !== ref) {
              setSelectedCliff(ref);
              refreshCliffSelection(map);
            }
            return;
          } else {
            popup
              .setLngLat(e.lngLat)
              .setHTML(cliffPopupHtml(cliffHit.properties as { ref?: string; name?: string; pending?: boolean }))
              .addTo(map);
          }
          return;
        }
        // Clicking outside while editing: a selected node is unselected first, so the whole cliff
        // is selected again; another click outside exits cliff editing (issue #536)
        if (cliffSelection.nodeId !== undefined) {
          setSelectedCliffNode(undefined);
          refreshCliffSelection(map);
          refreshCliffSource();
          return;
        }
        if (cliffSelection.key) {
          setSelectedCliff(undefined);
          refreshCliffSelection(map);
          return;
        }
        // A plain click on the map dismisses the active selection
        if (activeSelectionSlugs.length > 0) clearSidebarSelection?.();
        const features = map.queryRenderedFeatures(e.point, { layers: interactiveLayers });
        const feature = features.find((f) => !f.properties?.dimmed);
        if (!feature) return;

        // A single click on an element opens its overview page right away (issue #291)
        const href = feature.properties?.href;
        if (href) goto(href);
      });

      // Dragging an existing cliff node moves it (issue #55)
      map.on("mousedown", "cliff-points", (e) => onCliffMouseDown(map, e));
      map.on("mouseenter", "cliff-points", () => {
        if (!draggingCliff) map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "cliff-points", () => {
        if (!draggingCliff) map.getCanvas().style.cursor = "";
      });

      // Dragging a node of any visible cliff way moves it, and clicking one selects it (issue #536)
      map.on("mousedown", "cliff-edit-nodes", (e) => onCliffWayNodeMouseDown(map, e));
      map.on("mouseenter", "cliff-edit-nodes", () => {
        if (!draggingCliffWayNode) map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "cliff-edit-nodes", () => {
        if (!draggingCliffWayNode) map.getCanvas().style.cursor = "";
      });
      map.on("click", "cliff-edit-nodes", (e) => {
        if (!cliffEditingEnabled) return;
        const properties = e.features?.[0]?.properties as { key?: string; nodeId?: number } | undefined;
        if (!properties?.key || properties.nodeId === undefined) return;
        // Selecting a node of another cliff makes that cliff the one being edited
        if (cliffSelection.key !== properties.key) {
          setSelectedCliff(properties.key);
          refreshCliffSelection(map);
        }
        setSelectedCliffNode(properties.nodeId);
        refreshCliffSelection(map);
        refreshCliffSource();
      });

      // Dragging a node of the currently open route way moves it (issue #375)
      map.on("mousedown", "way-points", (e) => onWayNodeMouseDown(map, e));
      map.on("mouseleave", "way-points", () => {
        if (!draggingWayNode) map.getCanvas().style.cursor = "";
      });

      map.on("moveend", (e) => {
        if ((e as { originalEvent?: unknown }).originalEvent) {
          userPositioned = true;
          positioned = true;
          // The user took control of the camera: the next target move may re-position it
          cameraTargetKey = undefined;
        }
      });

      // The cliffs are loaded at high zoom from the static cliffs.json of the region: they are
      // never downloaded from the OSM API (issue #473)
      map.on("moveend", () => {
        void loadRegionCliffs(map);
        // Elements are (re)loaded for the viewport the camera landed on (issue #518)
        void loadMapElements(map);
        // The cliff/boulder entries of the Add menu follow the cliffs being shown (issue #536)
        syncAddFeaturesControl();
      });
    });

    return (shared = { map, element });
  }

  // ---------------------------------------------------------------------------------------------
  // Shared map hosting (issue #455): every consumer (LocationMap instances and the logbook
  // heatmap) mounts the same map element. The most recently attached one owns it, and on detach
  // the element is handed back to the previous still-mounted consumer (e.g. the tick dialog
  // closing above the logbook heatmap) or removed from the DOM when none remains.
  // ---------------------------------------------------------------------------------------------
  interface MapHost {
    host: HTMLElement;
    /** Called when the map element comes back to this host after being borrowed elsewhere */
    resume?: () => void;
  }
  const mapHosts: MapHost[] = [];

  export function attachSharedMap(host: HTMLElement, resume?: () => void) {
    const { map, element } = getSharedMap();
    const entry: MapHost = { host, resume };
    mapHosts.push(entry);
    host.appendChild(element);
    map.resize();
    // Instance-scoped state of the previous consumer (placement mode, add menu) must not
    // leak into the new one; the new consumer's own effects restore whatever it needs
    addFeaturesState = undefined;
    activePlacementMode = null;
    activeDrawMode = null;
    currentDrawPoints = [];
    currentOnmapclick = undefined;
    setSelectedCliff(undefined);
    removeCliffEditMarkers();
    map.getCanvas().style.cursor = "";
    syncAddFeaturesControl();
    return () => {
      const index = mapHosts.indexOf(entry);
      if (index >= 0) mapHosts.splice(index, 1);
      if (element.parentElement !== host) return;
      const previous = mapHosts.at(-1);
      if (previous) {
        previous.host.appendChild(element);
        map.resize();
        previous.resume?.();
      } else {
        element.remove();
      }
    };
  }

  /** True while the logbook heatmap draws its shift+drag bbox selection (issue #406): the shared
   * map's route lasso and hover popups stand down for the duration */
  let heatmapSelecting = false;
  export function setHeatmapSelecting(value: boolean) {
    heatmapSelecting = value;
  }
</script>

<script lang="ts">
  import { onMount, type Snippet } from "svelte";
  import type { GeographicFolderElement } from "@bloknote/common";
  import { getSidebarSelection } from "./shell/sidebar/selection.svelte";
  import { Button } from "#components/ui/button/index.js";

  let {
    currentSlug = "",
    currentFeature,
    /** Children of the visited place, from the page data that is already fetched: they feed the
     * map cache right away, before the whole dataset is downloaded (issue #521) */
    childrenFeatures = {},
    coordinates,
    fallbackCoordinates,
    bounds,
    draggable = false,
    placementMode = null,
    addFeatures,
    drawMode = null,
    drawPoints = [],
    zoom = 15,
    class: className = "",
    overlay,
    onmove,
    onmapclick,
    ondrawpoint,
    companionSlugs = {},
    cliffsEnabled = false,
    cliffsEditable = false,
    attachedWayIds,
    oncliffmove,
    oncliffwaymove,
    oncliffwayaddpoint,
    oncliffwaydeletepoint,
    oncliffwaypickparent,
    oncliffwaychangekind,
    oncliffwaysplit,
    routeWays = [],
    wayEditable = false,
    onwaynodemove,
  }: {
    currentSlug?: string;
    currentFeature?: OsmFeature | GeographicFolderElement | undefined;
    childrenFeatures?: Record<string, OsmFeature | GeographicFolderElement>;
    coordinates?: { lat: number; lon: number } | undefined;
    fallbackCoordinates?: { lat: number; lon: number } | undefined;
    bounds?: { x0: number; x1: number; y0: number; y1: number } | undefined;
    draggable?: boolean;
    placementMode?: "route" | "crag" | null;
    /** When set, an "Add" menu is shown with the other map commands to add routes, crags, boulders and cliffs */
    addFeatures?: { kinds: AddKind[]; active: AddKind | null; start: (kind: AddKind) => void };
    /** Drawing mode of a cliff line or boulder polygon from clicked points (issue #473) */
    drawMode?: "cliff" | "boulder" | null;
    /** The points placed so far in the current drawing */
    drawPoints?: { lat: number; lon: number }[];
    zoom?: number;
    class?: string;
    /** Floating bubble rendered at the top center of the map (placement and drawing hints, issue #534) */
    overlay?: Snippet;
    onmove?: (position: { lat: number; lon: number }) => void;
    onmapclick?: (position: { lat: number; lon: number }) => void;
    /** Called with every map click while a cliff or boulder is being drawn (issue #473) */
    ondrawpoint?: (position: { lat: number; lon: number }) => void;
    /** Map of route slug -> companion (bottom/top of the same route) slug, highlighted together (issue #135) */
    companionSlugs?: Record<string, string>;
    /** Shows the cliffs of the region at high zoom, only while a crag is selected (issue #55) */
    cliffsEnabled?: boolean;
    /** Lets the cliff points be dragged, cliffs be selected for editing and new ones be drawn (issue #55) */
    cliffsEditable?: boolean;
    /** Way ids that are members of a climbing area of the open place (issue #572): cliff ways
     * outside of this set are drawn dashed on the map */
    attachedWayIds?: Set<number>;
    oncliffmove?: (ref: string, position: { lat: number; lon: number }) => void;
    /** Records a move of a cliff way node (issue #473) */
    oncliffwaymove?: (key: string, nodeId: number, position: { lat: number; lon: number }) => void;
    /** Records the insertion of a new point in a cliff way (issue #473) */
    oncliffwayaddpoint?: (key: string, index: number, position: { lat: number; lon: number }) => void;
    /** Records the removal of a point from a cliff way (issue #473 feedback) */
    oncliffwaydeletepoint?: (key: string, nodeId: number) => void;
    /** Opens the parent picker for a cliff way (issue #536) */
    oncliffwaypickparent?: (key: string) => void;
    /** Toggles a cliff way between cliff and boulder (issue #536) */
    oncliffwaychangekind?: (key: string) => void;
    /** Splits a cliff way in two at one of its nodes (issue #536) */
    oncliffwaysplit?: (key: string, nodeId: number) => void;
    /** Ids of the route ways (children of the current item) drawn as lines on the map (issue #375) */
    routeWays?: number[];
    /** When set, the nodes of the currently open route way can be dragged (issue #375) */
    wayEditable?: boolean;
    onwaynodemove?: (node: OsmNode, position: { lat: number; lon: number }) => void;
  } = $props();

  let host: HTMLDivElement;
  let attached = $state(false);

  /** True while the map has no climbing data to display yet, either downloading or reading the local database */
  const elementsLoading = $derived(
    localDb.status === "unknown" ||
      localDb.status === "downloading" ||
      (localDb.status === "ready" && !allElementsLoaded),
  );

  const selection = getSidebarSelection();

  /** True while a cliff is being edited on the map: the standard controls make room for the
   * editing toolbar, and clicking outside exits (issue #536) */
  const editingCliff = $derived(cliffEditingEnabled && cliffSelection.key !== undefined);
  /** The selected cliff way, when the selection is a way (point cliffs only drag) */
  const selectedCliffWay = $derived.by(() => {
    const key = cliffSelection.key;
    if (!key || !key.includes("/w")) return undefined;
    return cliffWayEntry(key);
  });
  const selectedCliffIsBoulder = $derived(cliffSelection.key?.startsWith("rock/") ?? false);
  /** Splitting needs an inner node of an open line: rings and endpoints cannot split (issue #536) */
  const canSplitSelectedNode = $derived.by(() => {
    const entry = selectedCliffWay;
    const nodeId = cliffSelection.nodeId;
    if (!entry || nodeId === undefined) return false;
    const ids = entry.way.nodes;
    const closed = ids.length > 2 && ids[0] === ids.at(-1);
    const at = ids.indexOf(nodeId);
    return !closed && at > 0 && at < ids.length - 1;
  });

  function exitCliffEditing() {
    setSelectedCliff(undefined);
    if (shared?.map) {
      refreshCliffSelection(shared.map);
      refreshCliffSource();
    }
  }

  function deleteSelectedNode() {
    const key = cliffSelection.key;
    const nodeId = cliffSelection.nodeId;
    if (!key || nodeId === undefined) return;
    currentOnCliffWayDeletePoint?.(key, nodeId);
    setSelectedCliffNode(undefined);
    if (shared?.map) {
      refreshCliffSelection(shared.map);
      refreshCliffSource();
      refreshSelectedCliffSource(shared.map);
    }
  }

  // The lasso and the sidebar share the same selection: both highlight on the map and the tree
  $effect(() => {
    lassoSelect = (slugs) => {
      // Parent-wins: a selected area brings its children with it (issue #442)
      selection?.add(slugs);
    };
    clearSidebarSelection = () => {
      selection?.clear();
      selection?.setAnchor(undefined);
    };
  });

  // Reflect the "Add" menu state and the drawing state in the map control and sources.
  // Depends on `attached`: the first run happens before onMount creates the map controls
  // (update() then no-ops), and attachSharedMap clears the module state afterwards (issue #473)
  $effect(() => {
    addFeaturesState = addFeatures;
    if (attached) syncAddFeaturesControl();
  });

  $effect(() => {
    activeDrawMode = drawMode;
    currentDrawPoints = drawPoints;
    currentOnDrawPoint = ondrawpoint;
    if (attached && shared?.map) {
      shared.map.getCanvas().style.cursor = drawMode ? "crosshair" : "";
      refreshDrawingSource(shared.map);
    }
  });

  function moveToTarget() {
    if (!attached || !shared) return;
    const map = shared.map;

    const key = bounds
      ? `b:${bounds.x0},${bounds.y0},${bounds.x1},${bounds.y1}`
      : coordinates
        ? `c:${coordinates.lat},${coordinates.lon}`
        : undefined;
    // Nothing to move to, or the camera already flies to / sits on this exact target
    if (!key || cameraTargetKey === key) return;
    cameraTargetKey = key;
    positioned = true;

    if (bounds) {
      map.fitBounds(
        [
          [bounds.x0, bounds.y0],
          [bounds.x1, bounds.y1],
        ],
        { padding: 40, maxZoom: 16, duration: 600 },
      );
      return;
    }

    if (!coordinates) return;

    // The user placed the camera themselves: a target that is already visible is only
    // highlighted and selected, the map is not moved at all (issue #200)
    if (userPositioned && map.getBounds().contains([coordinates.lon, coordinates.lat])) {
      return;
    }

    map.flyTo({
      center: [coordinates.lon, coordinates.lat],
      zoom: Math.max(map.getZoom(), zoom),
      duration: 700,
    });
  }

  function getEffectiveCoordinates(): { lat: number; lon: number } | undefined {
    const feat = cachedCurrentFeature();
    // Sectors with children are contours enclosing all of them (issue #444): dragging their
    // representative point would desync the contour, so they have no draggable point (issue #563)
    if (feat?.properties.elementType === "sector") return undefined;

    if (coordinates) return coordinates;
    if (fallbackCoordinates) return fallbackCoordinates;
    if (!currentSlug) return undefined;
    if (!feat) return undefined;
    if (feat.geometry.type === "Point") {
      const [lon, lat] = feat.geometry.coordinates as [number, number];
      return { lat, lon };
    }
    if (feat.geometry.type === "LineString" && feat.geometry.coordinates.length > 0) {
      const coords = feat.geometry.coordinates as [number, number][];
      const lon = coords.reduce((sum, c) => sum + c[0], 0) / coords.length;
      const lat = coords.reduce((sum, c) => sum + c[1], 0) / coords.length;
      return { lat, lon };
    }
    return undefined;
  }

  /** The current page's element in the map cache, under any slug form (with or without `world/`) */
  function cachedCurrentFeature(): MapElementFeature | undefined {
    const cleanSlug = currentSlug.replace(/^world\//, "");
    return (
      featureCache.get(currentSlug) ??
      featureCache.get(cleanSlug) ??
      featureCache.get(`world/${cleanSlug}`)
    );
  }

  /** Whether the currently displayed feature is a cliff: those are highlighted as a line, not a center marker */
  function isCurrentCliff(): boolean {
    if (currentFeature && (currentFeature as OsmFeature).tags?.natural === "cliff") return true;
    return cachedCurrentFeature()?.properties.elementType === "cliff";
  }

  function updateDraggableMarker() {
    if (!attached || !shared) return;
    currentOnmove = onmove;
    // The feature's own point is the only drag handle, and only while the page is editable
    // (issue #563): no separate map pin, the selected ring circle is the highlight. Cliffs are
    // mapped as ways: their individual points drag through the cliff edit markers (issue #473).
    // While a route or sector is being placed, the placement pin is the only handle (issue #389).
    const coords =
      draggable && onmove && !activePlacementMode && !isCurrentCliff() ? getEffectiveCoordinates() : undefined;

    if (coords) {
      const props = cachedCurrentFeature()?.properties;
      setMarkerPosition(
        coords,
        props?.fillColor ?? FEATURE_COLORS.area.fill,
        props?.strokeColor && props.strokeColor !== "transparent" ? props.strokeColor : "#ffffff",
      );
    } else if (dragMarker) {
      dragMarker.remove();
      dragMarker = undefined;
    }
  }

  onMount(() => {
    const map = getSharedMap().map;
    if (typeof window !== "undefined") (window as any).__maplibre = map;
    const detach = attachSharedMap(host);
    attached = true;

    // Local creations appearing or disappearing (create, undo, redo) must be reflected in the
    // map cache right away: the cache is a plain snapshot that nothing else updates (issue #474)
    const unsyncLocalNodes = dataClient.onLocalNodesChanged(() => {
      if (!attached || !shared) return;
      syncLocalNodes(shared.map);
    });
    // The end insertion markers of the selected cliff stay a fixed pixel distance from the endpoint
    map.on("move", syncCliffEndInsertMarkers);

    const onMapReady = () => {
      // The camera flies to the page's target first: the element load deferred by isMoving()
      // below then queries the viewport it lands on, not the world view it starts from
      moveToTarget();
      syncLocalNodes(map);
      feedPageElements(map, currentSlug, childrenFeatures);
      if (currentFeature && currentFeature.type !== "geographic") {
        updateOrAddElement(map, currentSlug, currentFeature as OsmFeature, fallbackCoordinates);
      }
      void loadMapElements(map);
      updateActiveHighlight(currentSlug);
      updateDraggableMarker();
      applyColorMode(map, sharedColorMode);
    };

    if (map.getLayer("routes")) {
      onMapReady();
    } else {
      map.once("load", () => {
        onMapReady();
      });
    }

    const ro = new ResizeObserver(() => {
      if (attached && host.clientWidth > 0 && host.clientHeight > 0) {
        map.resize();
      }
    });
    ro.observe(host);

    return () => {
      detach();
      attached = false;
      ro.disconnect();
      unsyncLocalNodes();
      map.off("move", syncCliffEndInsertMarkers);
      dragMarker?.remove();
      dragMarker = undefined;
      // When the placement dialog closes (or any host unmounts), the pin is dropped with it
      placementMarker?.remove();
      placementMarker = undefined;
    };
  });

  // Watch for localDb becoming ready to load all elements
  $effect(() => {
    if (localDb.ready && shared?.map && !allElementsLoaded) {
      void loadMapElements(shared.map);
    }
  });

  // Locally created elements are mirrored into the database asynchronously: once it is ready they
  // can be pushed into the map cache as well (issue #389)
  $effect(() => {
    if (localDb.ready && shared?.map && attached) {
      syncLocalNodes(shared.map);
    }
  });

  // Add or update current feature if downloaded or updated upstream
  $effect(() => {
    if (currentSlug && currentFeature && currentFeature.type !== "geographic" && shared?.map) {
      updateOrAddElement(shared.map, currentSlug, currentFeature as OsmFeature, fallbackCoordinates);
    }
  });

  // Each visited place feeds its children into the map as the page data arrives (issue #521);
  // the effect also re-runs when a child disappears from the tree (deleted or moved away,
  // issue #537), pruning it from the map even when the last child is removed
  $effect(() => {
    if (attached && shared?.map) {
      feedPageElements(shared.map, currentSlug, childrenFeatures);
    }
  });

  // Sync placement mode cursor, click handler and placement pin
  $effect(() => {
    activePlacementMode = placementMode;
    currentOnmapclick = onmapclick;
    if (attached && shared?.map) {
      shared.map.getCanvas().style.cursor = placementMode ? "crosshair" : "";
      updatePlacementMarker();
      // The placement pin replaces the feature dot while placing (issue #389)
      updateDraggableMarker();
    }
  });

  // Ensure dot position synchronizes with updated coordinates (e.g. after redownload upstream)
  $effect(() => {
    if (currentSlug && coordinates && shared?.map) {
      updateElementCoordinates(shared.map, currentSlug, coordinates);
    }
  });

  // Checkmarks inside the circles of the sent routes (issue #567): the tick subjects are resolved
  // against the local database, attempts carry a dashed check. The layer lives on the shared map,
  // so the logbook heatmap shows the sent routes too.
  $effect(() => {
    const map = shared?.map;
    if (!localDb.ready || !map || !map.getSource("sent-checks")) return;
    const refs = [...new Set(atproto.ticks.filter((t) => t.subject).map((t) => `${t.subject!.type}-${t.subject!.id}`))];
    const attempts = new Set(
      atproto.ticks.filter((t) => t.subject && t.outcome === "attempt").map((t) => `${t.subject!.type}-${t.subject!.id}`),
    );
    if (refs.length === 0) {
      map.getSource<GeoJSONSource>("sent-checks")?.setData({ type: "FeatureCollection", features: [] });
      return;
    }
    let cancelled = false;
    void localDb.getByOsmRefs(refs).then((entries) => {
      if (cancelled) return;
      const features = Object.entries(entries).flatMap(([ref, entry]) => {
        const coords = getCoordinates(entry.data as OsmFeature);
        if (!coords) return [];
        return [
          {
            type: "Feature" as const,
            geometry: { type: "Point" as const, coordinates: [coords.lon, coords.lat] },
            properties: { attempt: attempts.has(ref), ref },
          },
        ];
      });
      map.getSource<GeoJSONSource>("sent-checks")?.setData({ type: "FeatureCollection", features });
    });
    return () => {
      cancelled = true;
    };
  });

  // React to target position / bounds / slug change
  $effect(() => {
    coordinates;
    bounds;
    currentSlug;
    if (attached && shared?.map) {
      moveToTarget();
      updateDraggableMarker();
      updateActiveHighlight(currentSlug);
    }
  });

  // On a fresh visit the database is still downloading when the map loads, so loadMapElements
  // found nothing (issue #150). Retry as soon as the database becomes ready.
  $effect(() => {
    if (localDb.ready && !allElementsLoaded && shared?.map) void loadMapElements(shared.map);
  });

  // Bottom/top companions of the current page's routes are highlighted and joined together (issue #135)
  $effect(() => {
    companionLookup = companionSlugs ?? {};
    if (attached && shared?.map) applyHighlightFilters(shared.map, currentSlug);
  });

  // Draws a line between the bottom and top points of the currently open route (issue #135)
  $effect(() => {
    const map = shared?.map;
    const source = map?.getSource<GeoJSONSource>("route-line");
    if (!attached || !map || !source) return;
    const cleanSlug = currentSlug.replace(/^world\//, "");
    const companion = companionLookup[cleanSlug] ?? companionLookup[currentSlug];
    const other = companion ? featureCache.get(companion) : undefined;
    const otherCoords =
      other && other.geometry.type === "Point" ? (other.geometry.coordinates as [number, number]) : undefined;
    if (!coordinates || !otherCoords) {
      source.setData({ type: "FeatureCollection", features: [] });
      return;
    }
    source.setData({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "LineString", coordinates: [[coordinates.lon, coordinates.lat], otherCoords] },
          properties: { slug: currentSlug, elementType: "route-line" },
        },
      ],
    });
  });

  // Highlight lasso/selected routes on the map when the sidebar selection changes
  $effect(() => {
    activeSelectionSlugs = selection ? [...selection.selected] : [];
    if (attached && shared?.map) applyHighlightFilters(shared.map, currentSlug);
  });

  // Ways mapped as routes (issues #280, #375): fetch the line geometry live from the OSM API and
  // draw the route ways of the current view as lines, next to their clustered center points. The
  // currently open route way is highlighted, and its nodes are draggable when editing.
  $effect(() => {
    const map = shared?.map;
    if (!attached || !map) return;
    const feature = currentFeature;
    const currentWayId =
      feature && feature.type === "way" && feature.id > 0 && featureToType(feature) === "route"
        ? feature.id
        : undefined;
    wayNodesEditable = wayEditable;
    currentOnWayNodeMove = onwaynodemove;
    // Navigating to another page drops the ways of the previous one right away
    if (wayContext.slug !== currentSlug || wayContext.wayId !== currentWayId) {
      wayContext = { wayId: currentWayId, slug: currentSlug };
      routeWaysData = [];
      refreshWaySources(map);
    }
    const ids = [...new Set([...(currentWayId ? [currentWayId] : []), ...routeWays])];
    if (ids.length === 0) return;
    let cancelled = false;
    getRouteWays(ids).then((geometries) => {
      if (cancelled) return;
      routeWaysData = geometries;
      refreshWaySources(map);
    });
    return () => {
      cancelled = true;
    };
  });

  // Redraws the way sources when the pending node moves change (edits and live drags)
  $effect(() => {
    const map = shared?.map;
    if (!attached || !map) return;
    routeWaysData;
    void movedWayNodes.size;
    for (const change of movedWayNodes.values()) void change.final;
    refreshWaySources(map);
  });

  // Fade the elements excluded by the active search filters on the map (issue #215). The dimming
  // is only applied once a search batch has settled (paused or done): re-pushing the whole source
  // on every streamed batch would stall the map while searching.
  $effect(() => {
    const active = searchState.active;
    const result = searchState.result;
    if (!attached || !shared?.map) return;
    dimMatches = active && result ? result.matches : undefined;
    if (result === undefined || result.status !== "searching") {
      // Typing restarts this effect on every keystroke while the previous search result is still
      // set, and applying the dimming recomputes the route clustering: without a debounce, the map
      // would block once per keystroke (issue #279). Rapid changes coalesce into one application.
      const map = shared.map;
      const timer = setTimeout(() => applySearchDimming(map), 250);
      return () => clearTimeout(timer);
    }
  });

  // Cliffs of the region under the camera (issues #55, #536): loaded on demand once the camera is
  // deep enough, and editable when the user is logged in.
  $effect(() => {
    cliffLayerEnabled = cliffsEnabled;
    cliffEditingEnabled = cliffsEditable;
    currentAttachedWayIds = attachedWayIds;
    currentOnCliffMove = oncliffmove;
    currentOnCliffWayMove = oncliffwaymove;
    currentOnCliffWayAddPoint = oncliffwayaddpoint;
    currentOnCliffWayDeletePoint = oncliffwaydeletepoint;
    currentOnCliffWayPickParent = oncliffwaypickparent;
    currentOnCliffWayChangeKind = oncliffwaychangekind;
    currentOnCliffWaySplit = oncliffwaysplit;
    if (!cliffsEditable && cliffSelection.key) {
      setSelectedCliff(undefined);
      if (attached && shared?.map) refreshCliffSelection(shared.map);
    }
    if (attached && shared?.map) {
      updateCliffLayerVisibility();
      void loadRegionCliffs(shared.map);
    }
  });

  // Redraw the cliff layer when the pending cliff edits change
  $effect(() => {
    void createdCliffs.size;
    void createdCliffWays.size;
    for (const entry of editedCliffWays.values()) void entry.way.nodes.length;
    for (const change of movedCliffs.values()) void change.final;
    for (const change of movedCliffWayNodes.values()) void change.final;
    // The attached way ids change when the relations of the open place change (issue #572)
    void attachedWayIds;
    if (attached && shared?.map) refreshCliffSource();
  });

  // Rebuild the editing markers of the selected cliff when it, its nodes or the selected node
  // change. Never during a live drag: rebuilding would destroy the marker being dragged.
  $effect(() => {
    if (draggingCliffWayNode) return;
    cliffSelection.key;
    cliffSelection.nodeId;
    void createdCliffWays.size;
    void editedCliffWays.size;
    for (const entry of editedCliffWays.values()) void entry.way.nodes.length;
    for (const change of movedCliffWayNodes.values()) void change.final;
    if (attached && shared?.map) refreshCliffSelection(shared.map);
  });
</script>

<div class={`relative ${className}`}>
  <div
    bind:this={host}
    class={`relative h-full w-full overflow-hidden rounded-md border border-border ${editingCliff ? "cliff-editing" : ""}`}
  >
    {#if editingCliff && cliffSelection.key}
      <!-- Cliff editing toolbar (issue #536): replaces the map controls while a cliff is selected.
           Clicking a cliff selects it for editing without navigating; the toolbar offers the cliff
           options (parent sector, boulder) and, once a point is clicked, the node options. -->
      <div
        class="absolute top-2 left-1/2 z-20 flex max-w-[calc(100%-1rem)] -translate-x-1/2 flex-col items-center gap-1.5 rounded-md border bg-background/95 p-2 shadow-sm backdrop-blur-sm"
      >
        <div class="flex w-full items-center gap-2">
          <span class="truncate text-sm font-medium">
            {selectedCliffWay?.way.tags?.name ?? (selectedCliffIsBoulder ? "Boulder" : "Cliff")}
          </span>
          <span class="rounded bg-muted px-1.5 py-0.5 text-[11px] whitespace-nowrap text-muted-foreground">
            {selectedCliffIsBoulder ? "Boulder" : "Cliff"}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            class="ms-auto"
            aria-label="Exit cliff editing"
            title="Exit cliff editing"
            onclick={exitCliffEditing}
          >
            <span class="icon-[lucide--x] size-4"></span>
          </Button>
        </div>
        {#if selectedCliffWay}
          <div class="flex flex-wrap justify-center gap-1">
            <Button size="xs" variant="outline" onclick={() => currentOnCliffWayPickParent?.(cliffSelection.key!)}>
              <span class="icon-[lucide--git-branch] shrink-0 size-3.5"></span>
              Pick parent sector
            </Button>
            <Button size="xs" variant="outline" onclick={() => currentOnCliffWayChangeKind?.(cliffSelection.key!)}>
              Change to {selectedCliffIsBoulder ? "cliff" : "boulder"}
            </Button>
          </div>
          {#if cliffSelection.nodeId !== undefined}
            <div class="flex flex-wrap justify-center gap-1">
              <Button
                size="xs"
                variant="outline"
                disabled={!canSplitSelectedNode}
                title={canSplitSelectedNode ? "Separate the way in two at this node" : "Pick an inner node of an open line"}
                onclick={() => currentOnCliffWaySplit?.(cliffSelection.key!, cliffSelection.nodeId!)}
              >
                <span class="icon-[lucide--split] shrink-0 size-3.5"></span>
                Split at node
              </Button>
              <Button size="xs" variant="outline" onclick={deleteSelectedNode}>
                <span class="icon-[lucide--trash-2] shrink-0 size-3.5"></span>
                Delete node
              </Button>
            </div>
          {/if}
        {/if}
        <p class="text-[11px] whitespace-nowrap text-muted-foreground">
          Drag the points to reshape, click a point to select it, click outside to exit.
        </p>
      </div>
    {/if}
    {#if clusterPreview}
      <!-- Hovered cluster preview (issues #396, #532): mouseable, clicking navigates to the
           corresponding element or the deepest parent of all the clustered elements -->
      <ClusterChartPreview
        counts={clusterPreview.counts}
        stats={clusterPreview.stats}
        x={clusterPreview.x}
        y={clusterPreview.y}
        onmouseenter={cancelHideClusterPreview}
        onmouseleave={hideClusterPreview}
        onclick={openClusterTarget}
      />
    {/if}
    {#if overlay}
      <!-- Floating bubble at the top of the map (placement and drawing hints, issue #534) -->
      <div class="absolute top-2 left-1/2 z-20 max-w-[calc(100%-1rem)] -translate-x-1/2">
        {@render overlay()}
      </div>
    {/if}
    {#if elementsLoading}
      <!-- Non-blocking: the user must still be able to pan/zoom the map while data loads (issue #141) -->
      <div
        class="pointer-events-none absolute top-2 right-2 z-10 flex items-center gap-2 rounded-md bg-background/80 px-3 py-2 shadow-sm backdrop-blur-sm"
      >
        <span class="icon-[lucide--loader-circle] shrink-0 size-4 animate-spin text-muted-foreground"></span>
        {#if localDb.status === "downloading" && localDb.total}
          <span class="text-xs text-muted-foreground">
            {localDb.phase === "parsing" ? "Parsing" : "Downloading"} climbing data
            {Math.min(100, Math.round((localDb.loaded / localDb.total) * 100))}%
          </span>
        {:else}
          <span class="text-xs text-muted-foreground">Loading climbing data...</span>
        {/if}
      </div>
    {/if}
    {#if cliffsLoading && !elementsLoading}
      <!-- The cliffs load per region at high zoom, on top of the climbing data (issue #568) -->
      <div
        class="pointer-events-none absolute top-2 right-2 z-10 flex items-center gap-2 rounded-md bg-background/80 px-3 py-2 shadow-sm backdrop-blur-sm"
      >
        <span class="icon-[lucide--loader-circle] shrink-0 size-4 animate-spin text-muted-foreground"></span>
        <span class="text-xs text-muted-foreground">Loading cliffs...</span>
      </div>
    {/if}
  </div>
</div>

<style>
  /* The compass (pitch indicator) doubles as a north arrow: visible in 3D, and whenever the
     map is rotated so north is not up (issue #213) */
  :global(.location-map-host .maplibregl-ctrl-compass) {
    display: none;
  }
  :global(.location-map-host.map-3d .maplibregl-ctrl-compass),
  :global(.location-map-host.map-rotated .maplibregl-ctrl-compass) {
    display: block;
  }
  /* MapLibre popups are white, whatever the theme */
  :global(.location-map-popup .maplibregl-popup-content) {
    background: var(--popover);
    color: var(--popover-foreground);
    padding: 4px 8px;
    font-size: 0.75rem;
  }
  :global(.location-map-popup.maplibregl-popup-anchor-top .maplibregl-popup-tip),
  :global(.location-map-popup.maplibregl-popup-anchor-top-left .maplibregl-popup-tip),
  :global(.location-map-popup.maplibregl-popup-anchor-top-right .maplibregl-popup-tip) {
    border-bottom-color: var(--popover);
  }
  :global(.location-map-popup.maplibregl-popup-anchor-bottom .maplibregl-popup-tip),
  :global(.location-map-popup.maplibregl-popup-anchor-bottom-left .maplibregl-popup-tip),
  :global(.location-map-popup.maplibregl-popup-anchor-bottom-right .maplibregl-popup-tip) {
    border-top-color: var(--popover);
  }
  :global(.location-map-popup.maplibregl-popup-anchor-left .maplibregl-popup-tip) {
    border-right-color: var(--popover);
  }
  :global(.location-map-popup.maplibregl-popup-anchor-right .maplibregl-popup-tip) {
    border-left-color: var(--popover);
  }
  /* Freehand selection lasso drawn with shift+drag */
  :global(.map-lasso-overlay) {
    position: absolute;
    inset: 0;
    z-index: 5;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
  :global(.map-lasso-overlay .map-lasso) {
    fill: rgba(37, 99, 235, 0.1);
    stroke: #2563eb;
    stroke-width: 1.5;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  /* Draggable vertex of the selected cliff way (issue #473) */
  :global(.cliff-vertex-marker) {
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: #2563eb;
    border: 2px solid #ffffff;
    box-shadow: 0 0 0 1px rgb(0 0 0 / 0.2);
    cursor: grab;
    pointer-events: auto;
  }
  :global(.cliff-vertex-marker.created) {
    background: #16a34a;
  }
  /* The vertex whose node is selected: the toolbar offers to split or delete it (issue #536) */
  :global(.cliff-vertex-marker.selected) {
    box-shadow:
      0 0 0 2px #2563eb,
      0 0 0 4px rgb(37 99 235 / 0.3);
  }
  /* While a cliff is being edited, the standard controls make room for the editing toolbar
     (issue #536): the zoom/locate/terrain cluster and the Add control are hidden */
  :global(.cliff-editing .maplibregl-ctrl-group),
  :global(.cliff-editing .map-add-ctrl) {
    display: none;
  }
  /* Point insertion button between the vertices of the selected cliff way (issue #473) */
  :global(.cliff-insert-marker) {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #ffffff;
    border: 1px solid rgb(0 0 0 / 0.2);
    color: #2563eb;
    font-size: 12px;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.2);
  }
  :global(.cliff-insert-marker:hover) {
    background: #eff6ff;
  }
  /* "Add" control with its feature-kind dropdown menu (issue #473) */
  :global(.map-add-ctrl) {
    position: relative;
  }
  :global(.map-add-menu) {
    position: absolute;
    top: 100%;
    right: 0;
    z-index: 10;
    display: flex;
    flex-direction: column;
    min-width: 8rem;
    margin-top: 4px;
    overflow: hidden;
    background: #ffffff;
    color: #1e293b;
    border: 1px solid rgb(0 0 0 / 0.1);
    border-radius: 6px;
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.2);
  }
  /* Cannot rely on the Tailwind `hidden` utility: unlayered component styles always win over the
   * layered utilities, so the menu would stay visible (issue #473 feedback) */
  :global(.map-add-menu.hidden) {
    display: none;
  }
  :global(.map-add-menu button) {
    padding: 6px 12px;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
    border: none;
    background: none;
  }
  :global(.map-add-menu button:hover) {
    background: #f1f5f9;
  }
  :global(.map-add-menu button.active) {
    background: var(--primary, #2563eb);
    color: #ffffff;
  }
</style>
