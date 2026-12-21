import { TerraDraw, TerraDrawSelectMode } from "terra-draw";
import { TerraDrawMapLibreGLAdapter } from "terra-draw-maplibre-gl-adapter";
import type { Map as MapLibreMap } from "#lib/maplibre.js";
import { EDIT_HANDLES } from "#components/edit-handles.js";

/**
 * Vertex editing of the selected cliff way with Terra Draw (issues #616, #617): the way is loaded
 * into Terra Draw's own GeoJSON store, which exposes its vertices as draggable handles and the
 * segment midpoints as draggable insertion points. The app keeps its own visuals (the
 * `cliff-edit-nodes` layer, the selected-line highlight) and its own pending-edit recording —
 * Terra Draw only owns the handle interaction, so the callbacks below route straight into the
 * same handlers the editing toolbar used.
 *
 * Split at node stays bespoke: clicking a node of the `cliff-edit-nodes` layer selects it and the
 * toolbar splits there (Terra Draw has no per-vertex click concept).
 */

export interface CliffDrawCallbacks {
  /** Records a moved vertex: the way key, the vertex index in the way's node list and the new position */
  onVertexMove: (key: string, index: number, position: { lat: number; lon: number }) => void;
  /** Records a vertex inserted at `index` (0 = before the first point, length = after the last) */
  onVertexInsert: (key: string, index: number, position: { lat: number; lon: number }) => void;
}

let draw: TerraDraw | undefined;
let featureKey: string | undefined;
let featureId: string | undefined;
/** The coordinates Terra Draw currently holds, to diff every change against */
let drawn: [number, number][] = [];

/** True while a cliff way is loaded into Terra Draw */
/** Reports the vertex change of one store update: a drag moves a vertex, a midpoint drag inserts one */
function reportChange(key: string, callbacks: CliffDrawCallbacks): void {
  const feature = draw!.getSnapshotFeature(featureId!);
  if (!feature || feature.geometry.type !== "LineString") return;
  const next = feature.geometry.coordinates as [number, number][];
  const previous = drawn;
  drawn = next.map((c) => [c[0], c[1]] as [number, number]);
  if (next.length === previous.length) {
    for (let index = 0; index < next.length; index++) {
      if (next[index]![0] !== previous[index]?.[0] || next[index]![1] !== previous[index]?.[1]) {
        callbacks.onVertexMove(key, index, { lon: next[index]![0], lat: next[index]![1] });
        return;
      }
    }
  } else if (next.length === previous.length + 1) {
    // A midpoint drag inserted a vertex: the first differing index is the insertion point
    for (let index = 0; index < next.length; index++) {
      const before = previous[index];
      if (!before || next[index]![0] !== before[0] || next[index]![1] !== before[1]) {
        callbacks.onVertexInsert(key, index, { lon: next[index]![0], lat: next[index]![1] });
        return;
      }
    }
  }
  // Deletions go through the editing toolbar (delete the selected node), not through Terra Draw
}

/** Loads the selected cliff way into Terra Draw, replacing any previously loaded one */
export function startCliffDraw(
  map: MapLibreMap,
  key: string,
  coordinates: [number, number][],
  callbacks: CliffDrawCallbacks,
): void {
  if (!draw) {
    const selectMode = new TerraDrawSelectMode({
      pointerDistance: 20,
      flags: {
        select: {
          feature: {
            draggable: false,
            coordinates: { draggable: true, midpoints: { draggable: true }, deletable: false },
          },
        },
      },
      // The handle colors match the cliff-edit-nodes layer, so the overlapping circles read as one
      styles: {
        selectedPointColor: EDIT_HANDLES.selectedColor,
        selectedPointWidth: 4,
        selectedPointOutlineColor: EDIT_HANDLES.outlineColor,
        selectedPointOutlineWidth: 1,
        midPointColor: EDIT_HANDLES.midPointColor,
        midPointOutlineColor: EDIT_HANDLES.outlineColor,
        midPointWidth: EDIT_HANDLES.midPointRadius,
      },
    });
    draw = new TerraDraw({
      adapter: new TerraDrawMapLibreGLAdapter({ map, renderBelowLayerId: "cliff-edit-nodes" }),
      modes: [selectMode],
    });
    draw.start();
    draw.setMode("select");
    draw.on("change", (ids) => {
      if (featureKey && featureId && ids.includes(featureId)) reportChange(featureKey, callbacks);
    });
  }
  if (featureId && featureKey !== key) {
    draw.removeFeatures([featureId]);
    featureId = undefined;
  }
  featureKey = key;
  drawn = coordinates.map((c) => [c[0], c[1]] as [number, number]);
  if (!featureId || !draw.hasFeature(featureId)) {
    // Terra Draw assigns its own ids on add: the cliff key travels as a property to find it back
    draw.addFeatures([
      {
        type: "Feature",
        geometry: { type: "LineString", coordinates: drawn },
        properties: { mode: "select", cliffKey: key },
      },
    ]);
    featureId = draw.getSnapshot().find((feature) => feature.properties?.cliffKey === key)?.id as string | undefined;
  }
  if (featureId) draw.selectFeature(featureId);
}

/** Replaces the drawn geometry after an external change (undo, toolbar action, OSM refresh) */
export function syncCliffDraw(coordinates: [number, number][]): void {
  if (!draw || !featureId || !draw.hasFeature(featureId)) return;
  const same =
    drawn.length === coordinates.length &&
    drawn.every((c, index) => c[0] === coordinates[index]?.[0] && c[1] === coordinates[index]?.[1]);
  if (same) return;
  drawn = coordinates.map((c) => [c[0], c[1]] as [number, number]);
  draw.updateFeatureGeometry(featureId, { type: "LineString", coordinates: drawn });
}

/** Unloads the cliff way: the handles disappear, the instance stays for the next selection */
export function stopCliffDraw(): void {
  if (draw && featureId && draw.hasFeature(featureId)) draw.removeFeatures([featureId]);
  featureId = undefined;
  featureKey = undefined;
  drawn = [];
}
