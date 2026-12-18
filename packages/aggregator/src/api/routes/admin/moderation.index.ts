import { createMiddleware } from "hono/factory";

import { env } from "../../../config/env";
import * as HttpStatusCodes from "../../http-status-codes.ts";
import type { AppBindings } from "../../lib/types";
import { createRouter } from "../../lib/create-app.ts";

import * as routes from "./moderation.routes.ts";
import * as handlers from "./moderation.handlers.ts";

/** The moderation endpoints are only reachable with the admin bearer token (issue #447). When
 * ADMIN_TOKEN is unset, the moderation is unconfigured and every request is refused. */
const adminAuth = createMiddleware<AppBindings>(async (c, next) => {
  if (!env.ADMIN_TOKEN) {
    return c.json({ error: "Moderation is not configured" }, HttpStatusCodes.SERVICE_UNAVAILABLE);
  }
  if (c.req.header("authorization") !== `Bearer ${env.ADMIN_TOKEN}`) {
    return c.json({ error: "Invalid admin token" }, HttpStatusCodes.UNAUTHORIZED);
  }
  await next();
});

const router = createRouter();
// Scoped to /admin/*: sub-apps are mounted at "/" so an unscoped middleware would leak onto the
// whole versioned API (the osm routes would start demanding the admin token)
router.use("/admin/*", adminAuth);
router
  .openapi(routes.list, handlers.list)
  .openapi(routes.hide, handlers.hide)
  .openapi(routes.unhide, handlers.unhide)
  .openapi(routes.listReports, handlers.listReports)
  .openapi(routes.resolveReport, handlers.resolveReport);

export default router;
