import * as maplibre from "maplibre-gl";
import { setWorkerUrl } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Protocol } from "pmtiles";

setWorkerUrl(maplibreWorkerUrl);

// The cliff tiles are served as PMTiles archives (issue #616): MapLibre fetches them through
// range requests, so only the tiles of the visited viewports travel. The protocol is global and
// registered once on import; the sources using it are created in getSharedMap().
const pmtilesProtocol = new Protocol();
maplibre.addProtocol("pmtiles", pmtilesProtocol.tile as never);

export * from "maplibre-gl";
