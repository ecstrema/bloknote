import { TerraDrawExtend, type TerraDrawChanges } from "terra-draw";

/** A Terra Draw point, at normalized image coordinates */
export type DrawnPoint = { x: number; y: number; midPoint: boolean };

/**
 * Terra Draw on an image instead of a map (issue #716). The image is a plane where lng = x and
 * lat = -y, both normalized to [0, 1]: a 1° square at the equator, where web-mercator is linear,
 * so the midpoints and drags of the select mode stay true to the image. Projections read the
 * element's rect, which includes the zoom and pan transforms of the viewer.
 */
export class TerraDrawImageAdapter extends TerraDrawExtend.TerraDrawBaseAdapter {
  constructor(
    private element: HTMLElement,
    /** Receives Terra Draw's points: the editor draws them in the map style, the overlay the lines */
    private onRender: (points: DrawnPoint[]) => void,
  ) {
    super({ coordinatePrecision: 6 });
  }

  getMapEventElement() {
    return this.element;
  }

  project(lng: number, lat: number) {
    const { width, height } = this.element.getBoundingClientRect();
    return { x: lng * width, y: -lat * height };
  }

  unproject(x: number, y: number) {
    const { width, height } = this.element.getBoundingClientRect();
    return { lng: x / width, lat: -y / height };
  }

  getLngLatFromEvent(event: PointerEvent | MouseEvent) {
    const { left, top } = this.element.getBoundingClientRect();
    return this.unproject(event.clientX - left, event.clientY - top);
  }

  setCursor(cursor: Parameters<TerraDrawExtend.TerraDrawBaseAdapter["setCursor"]>[0]) {
    if (cursor === "unset") this.element.style.removeProperty("cursor");
    else this.element.style.cursor = cursor;
  }

  setDraggability() {}

  setDoubleClickToZoom() {}

  override register(callbacks: Parameters<TerraDrawExtend.TerraDrawBaseAdapter["register"]>[0]) {
    super.register(callbacks);
    this._currentModeCallbacks?.onReady?.();
  }

  render(changes: TerraDrawChanges) {
    const points: DrawnPoint[] = [];
    for (const feature of [...changes.created, ...changes.updated, ...changes.unchanged]) {
      if (feature.geometry.type !== "Point") continue;
      const [lng, lat] = feature.geometry.coordinates as [number, number];
      points.push({ x: lng, y: -lat, midPoint: Boolean(feature.properties.midPoint) });
    }
    this.onRender(points);
  }

  clear() {
    this._currentModeCallbacks?.onClear();
    this.onRender([]);
  }
}
