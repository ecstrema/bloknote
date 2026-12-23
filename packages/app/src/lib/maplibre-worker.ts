// The maplibre worker loads the cliff tiles through the pmtiles protocol. MapLibre only knows
// about protocols registered in its own scope, so the protocol is registered here, in the worker,
// as well as on the main thread: without it the worker silently served empty tiles and the map
// showed no cliffs at all (issue #794).
import "maplibre-gl/dist/maplibre-gl-worker.mjs";
import { Protocol } from "pmtiles";

const protocol = new Protocol();
(self as unknown as { addProtocol: (scheme: string, handler: unknown) => void }).addProtocol(
    "pmtiles",
    protocol.tile,
);
