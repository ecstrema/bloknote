import { createRouter } from "../../lib/create-app.ts";

import * as routes from "./osm.routes.ts";
import * as handlers from "./osm.handlers.ts";

const router = createRouter()
  .openapi(routes.summary, handlers.summary)
  .openapi(routes.comments, handlers.comments)
  .openapi(routes.commentReports, handlers.commentReports)
  .openapi(routes.ticks, handlers.ticks)
  .openapi(routes.ticksBatch, handlers.ticksBatch)
  .openapi(routes.ticksQuery, handlers.ticksQuery)
  .openapi(routes.bookmarks, handlers.bookmarks)
  .openapi(routes.ratings, handlers.ratings)
  .openapi(routes.authors, handlers.authors);

export default router;
