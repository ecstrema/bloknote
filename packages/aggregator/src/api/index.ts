import { env } from "../config/env";

import configureOpenAPI from "./lib/configure-openapi";
import createApp, { createRouter } from "./lib/create-app";

import health from "./routes/health.route.ts";
import moderation from "./routes/admin/moderation.index.ts";
import osmRoutes from "./routes/osm/osm.index.ts";

const app = createApp();

configureOpenAPI(app);

// Health check (no /v1 prefix)
app.route("/", health);

// Versioned API
const api = createRouter().basePath(env.API_BASE_PATH);

const routes = [osmRoutes, moderation];

routes.forEach((route) => {
  api.route("/", route);
});

app.route("/", api);

export default app;
