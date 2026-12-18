import { Map as MapLibreMap } from "#lib/maplibre.js";
import { VECTOR_STYLE } from "#lib/components/location-map-helper.js";

/**
 * Static map screenshot for the printed guide (issue #598): a detached MapLibre map draws the
 * vector style once off-screen and its canvas becomes a PNG data URL. `preserveDrawingBuffer`
 * keeps the canvas readable after the render, which the interactive shared map cannot afford.
 */

const WIDTH = 1000;
const HEIGHT = 700;

export async function renderMapScreenshot(bounds: [[number, number], [number, number]]): Promise<string | undefined> {
  if (typeof document === "undefined") return undefined;
  const container = document.createElement("div");
  container.style.cssText = `position:fixed;left:-20000px;top:0;width:${WIDTH}px;height:${HEIGHT}px;`;
  document.body.appendChild(container);
  let map: MapLibreMap | undefined;
  try {
    map = new MapLibreMap({
      container,
      style: VECTOR_STYLE,
      interactive: false,
      // The canvas must stay readable after the render for the data URL
      canvasContextAttributes: { preserveDrawingBuffer: true },
      attributionControl: false,
      fadeDuration: 0,
    });
    await map.once("load");
    map.fitBounds(bounds, { padding: 24, duration: 0 });
    await map.once("idle");
    return map.getCanvas().toDataURL("image/png");
  } catch {
    // Offline or failed style: the overview prints without the screenshot
    return undefined;
  } finally {
    map?.remove();
    container.remove();
  }
}
