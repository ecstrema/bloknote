import { Marker, type Map as MapLibreMap, type MapLayerMouseEvent, type MapMouseEvent } from "#lib/maplibre.js";

/**
 * Shared drag mechanics of the map points (issues #210, #212): MapLibre only starts a marker drag
 * once the pointer moves past the click tolerance and keeps the drag-pan handler active until
 * then, and plain canvas drags pan the map — so every drag freezes the camera on pointer down and
 * restores it on release.
 */

/**
 * Drags a point on the canvas: freezes the camera, tracks the mouse and reports the release
 * position. `onEnd` always runs on release; whether the point actually moved is up to the caller.
 */
export function dragOnMap(
  map: MapLibreMap,
  e: MapLayerMouseEvent,
  onMove: (position: { lat: number; lon: number }) => void,
  onEnd: (position: { lat: number; lon: number }) => void,
): void {
  e.preventDefault();
  map.dragPan.disable();
  map.getCanvas().style.cursor = "grabbing";
  let last = { lat: e.lngLat.lat, lon: e.lngLat.lng };
  const move = (ev: MapMouseEvent) => {
    last = { lat: ev.lngLat.lat, lon: ev.lngLat.lng };
    onMove(last);
  };
  map.on("mousemove", move);
  window.addEventListener(
    "mouseup",
    () => {
      map.off("mousemove", move);
      map.dragPan.enable();
      map.getCanvas().style.cursor = "";
      onEnd(last);
    },
    { once: true },
  );
}

/** Makes a draggable marker freeze the camera while dragged, and reports the release position. */
export function draggableMarker(
  map: MapLibreMap,
  marker: Marker,
  onDragEnd: (position: { lat: number; lon: number }) => void,
): Marker {
  const element = marker.getElement();
  element.style.cursor = "grab";
  element.addEventListener("pointerdown", () => map.dragPan.disable());
  element.addEventListener("pointerup", () => map.dragPan.enable());
  // `dragend` also restores the camera, covering releases that happen outside of the element
  marker.on("dragend", () => {
    map.dragPan.enable();
    const lngLat = marker.getLngLat();
    onDragEnd({ lat: lngLat.lat, lon: lngLat.lng });
  });
  return marker;
}
