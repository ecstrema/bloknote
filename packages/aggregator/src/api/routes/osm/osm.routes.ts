import { createRoute, z } from "@hono/zod-openapi";

import * as HttpStatusCodes from "../../http-status-codes.ts";
import jsonContent from "../../lib/openapi/helpers/json-content.ts";
import {
  selectBookmarksSchema,
  selectCommentsSchema,
  selectRatingsSchema,
  selectSummarySchema,
  selectTicksSchema,
} from "../../../database/schema.ts";
import createErrorSchema from "../../lib/openapi/schemas/create-error-schema.ts";
import OsmParamsSchema from "../../lib/openapi/schemas/osm-params.ts";

const tags = ["osm"];

export const summary = createRoute({
  method: "get",
  path: "/osm/{osm_type}/{osm_id}",
  request: {
    params: OsmParamsSchema,
  },
  tags,
  responses: {
    [HttpStatusCodes.OK]: jsonContent(
      selectSummarySchema,
      "Summary of the specified OSM resource",
    ),
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(OsmParamsSchema),
      "Invalid OSM resource parameters",
    ),
  },
});

export const comments = createRoute({
  method: "get",
  path: "/osm/{osm_type}/{osm_id}/comments",
  request: {
    params: OsmParamsSchema,
  },
  tags,
  responses: {
    [HttpStatusCodes.OK]: jsonContent(
      z.array(selectCommentsSchema),
      "List of comments for the specified OSM resource",
    ),
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(OsmParamsSchema),
      "Invalid OSM resource parameters",
    ),
  },
});

export const ticks = createRoute({
  method: "get",
  path: "/osm/{osm_type}/{osm_id}/ticks",
  request: {
    params: OsmParamsSchema,
  },
  tags,
  responses: {
    [HttpStatusCodes.OK]: jsonContent(
      z.array(selectTicksSchema),
      "List of ticks for the specified OSM resource",
    ),
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(OsmParamsSchema),
      "Invalid OSM resource parameters",
    ),
  },
});

export const ticksBatch = createRoute({
  method: "post",
  path: "/osm/ticks-batch",
  request: {
    body: jsonContent(
      z.object({
        subjects: z
          .array(
            z.object({
              type: z.enum(["node", "way", "relation"]),
              id: z.coerce.number().int().positive(),
            }),
          )
          .max(500),
      }),
      "The OSM subjects to list the ticks of",
    ),
  },
  tags,
  responses: {
    [HttpStatusCodes.OK]: jsonContent(
      z.array(selectTicksSchema),
      "List of the ticks of every specified OSM resource",
    ),
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(OsmParamsSchema),
      "Invalid OSM resource parameters",
    ),
  },
});

/** Query schema of the paginated ticks route (issue #608): `filter[element]=n1637484,w16373838` */
const TicksQuerySchema = z.object({
  "filter[element]": z
    .string()
    .min(1)
    .refine(
      (value) => value.split(",").every((ref) => /^[nwr]\d+$/i.test(ref.trim())),
      "Every element must be an OSM reference like n1637484, w16373838 or r648383",
    )
    .openapi({
      param: { name: "filter[element]", in: "query", required: true },
      description: "Comma-separated OSM references to list the ticks of",
      example: "n1637484,w16373838,n648383",
    }),
  cursor: z.string().optional().openapi({
    param: { name: "cursor", in: "query", required: false },
    description: "The next_cursor of the previous page",
  }),
  limit: z.coerce.number().int().min(1).max(500).default(100).openapi({
    param: { name: "limit", in: "query", required: false },
    description: "Page size, at most 500",
  }),
});

/** Paginated ticks of several OSM elements at once (issue #608), following the API convention */
export const ticksQuery = createRoute({
  method: "get",
  path: "/ticks",
  request: {
    query: TicksQuerySchema,
  },
  tags,
  responses: {
    [HttpStatusCodes.OK]: jsonContent(
      z.object({
        ticks: z.array(selectTicksSchema),
        next_cursor: z.string().nullable(),
      }),
      "One page of the ticks of the specified OSM elements, from the most recent one",
    ),
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(TicksQuerySchema),
      "Invalid query parameters",
    ),
  },
});

export const bookmarks = createRoute({
  method: "get",
  path: "/osm/{osm_type}/{osm_id}/bookmarks",
  request: {
    params: OsmParamsSchema,
  },
  tags,
  responses: {
    [HttpStatusCodes.OK]: jsonContent(
      z.array(selectBookmarksSchema),
      "List of bookmarks for the specified OSM resource",
    ),
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(OsmParamsSchema),
      "Invalid OSM resource parameters",
    ),
  },
});

export const ratings = createRoute({
  method: "get",
  path: "/osm/{osm_type}/{osm_id}/ratings",
  request: {
    params: OsmParamsSchema,
  },
  tags,
  responses: {
    [HttpStatusCodes.OK]: jsonContent(
      z.array(selectRatingsSchema),
      "List of ratings for the specified OSM resource",
    ),
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(OsmParamsSchema),
      "Invalid OSM resource parameters",
    ),
  },
});

/** Query schema of the batched author lookup (issue #596): `dids=did:plc:...,did:plc:...` */
const AuthorsQuerySchema = z.object({
  dids: z
    .string()
    .min(1)
    .refine(
      (value) => {
        const list = value.split(",");
        return list.length <= 500 && list.every((did) => /^did:[a-z0-9]+:\S+$/i.test(did.trim()));
      },
      "Comma-separated Bluesky DIDs, at most 500 of them",
    )
    .openapi({
      param: { name: "dids", in: "query", required: true },
      description: "Comma-separated Bluesky DIDs to look up",
      example: "did:plc:aghfb2367fbwf67gfsf,did:plc:b2j7ddkpnbuudwcdmdfuhkyu",
    }),
});

/** The subset of the given DIDs that authored at least one Bloknote record (issue #596), for the
 * app to intersect the user's Bluesky follows with the indexed authors */
export const authors = createRoute({
  method: "get",
  path: "/authors",
  request: {
    query: AuthorsQuerySchema,
  },
  tags,
  responses: {
    [HttpStatusCodes.OK]: jsonContent(
      z.object({ authors: z.array(z.string()) }),
      "The subset of the given DIDs that authored at least one Bloknote record",
    ),
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(AuthorsQuerySchema),
      "Invalid query parameters",
    ),
  },
});

/** Body of a comment report (issue #688): identifies the comment by its at-uri, with an optional
 * reason and the reporter DID when the client is logged in */
const CreateCommentReportSchema = z.object({
  uri: z.string().min(1).max(500),
  reason: z.string().trim().max(500).optional(),
  reporter: z.string().regex(/^did:[a-z0-9]+:\S+$/i).optional(),
});

/** Stores a report about a community comment for the moderation queue (issue #688). The comment
 * snapshot is resolved server-side, and duplicates by the same reporter are silently dropped. */
export const commentReports = createRoute({
  method: "post",
  path: "/comment-reports",
  request: {
    body: jsonContent(CreateCommentReportSchema, "The comment to report, with an optional reason"),
  },
  tags,
  responses: {
    [HttpStatusCodes.NO_CONTENT]: {
      description: "The report is stored (or was already reported by the same person)",
    },
    [HttpStatusCodes.NOT_FOUND]: {
      description: "The comment does not exist (anymore)",
    },
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(CreateCommentReportSchema),
      "Invalid body",
    ),
  },
});

export type OsmSummaryRoute = typeof summary;
export type OsmCommentsRoute = typeof comments;
export type OsmTicksRoute = typeof ticks;
export type OsmTicksBatchRoute = typeof ticksBatch;
export type OsmTicksQueryRoute = typeof ticksQuery;
export type OsmRatingsRoute = typeof ratings;
export type OsmBookmarksRoute = typeof bookmarks;
export type OsmAuthorsRoute = typeof authors;
export type OsmCommentReportsRoute = typeof commentReports;
