import { createRoute, z } from "@hono/zod-openapi";

import * as HttpStatusCodes from "../../http-status-codes.ts";
import jsonContent from "../../lib/openapi/helpers/json-content.ts";
import createErrorSchema from "../../lib/openapi/schemas/create-error-schema.ts";

const tags = ["admin"];

/** Either a comment uri or an author did, exactly one of them (issue #447) */
const ModerationTargetSchema = z
  .object({
    uri: z.string().optional(),
    did: z.string().optional(),
  })
  .refine((target) => Boolean(target.uri) !== Boolean(target.did), {
    message: "Provide exactly one of `uri` (a comment) or `did` (an author)",
  });

const hiddenCommentSchema = z.object({
  uri: z.string(),
  hidden_at: z.iso.datetime(),
});

const hiddenAuthorSchema = z.object({
  did: z.string(),
  hidden_at: z.iso.datetime(),
});

/** A pending report of a community comment (issue #688): a snapshot of the comment at reporting
 * time, so the queue stays readable even when the record is edited or deleted afterwards */
const commentReportSchema = z.object({
  id: z.number().int().positive(),
  uri: z.string(),
  author: z.string(),
  text: z.string(),
  osm_type: z.enum(["node", "way", "relation"]),
  osm_id: z.number().int().positive(),
  reporter: z.string().nullable(),
  reason: z.string().nullable(),
  created_at: z.iso.datetime(),
});

const resolveReportSchema = z.object({
  id: z.number().int().positive(),
});

export const list = createRoute({
  method: "get",
  path: "/admin/moderation",
  tags,
  responses: {
    [HttpStatusCodes.OK]: jsonContent(
      z.object({
        comments: z.array(hiddenCommentSchema),
        authors: z.array(hiddenAuthorSchema),
      }),
      "The hidden comments and hidden authors (issue #447)",
    ),
  },
});

export const hide = createRoute({
  method: "post",
  path: "/admin/moderation/hide",
  request: {
    body: jsonContent(ModerationTargetSchema, "The comment or the author to hide"),
  },
  tags,
  responses: {
    [HttpStatusCodes.NO_CONTENT]: { description: "The comment or the author is now hidden" },
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(ModerationTargetSchema),
      "Invalid body",
    ),
  },
});

export const unhide = createRoute({
  method: "post",
  path: "/admin/moderation/unhide",
  request: {
    body: jsonContent(ModerationTargetSchema, "The comment or the author to make visible again"),
  },
  tags,
  responses: {
    [HttpStatusCodes.NO_CONTENT]: { description: "The comment or the author is visible again" },
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(ModerationTargetSchema),
      "Invalid body",
    ),
  },
});

export const listReports = createRoute({
  method: "get",
  path: "/admin/moderation/reports",
  tags,
  responses: {
    [HttpStatusCodes.OK]: jsonContent(
      z.array(commentReportSchema),
      "The pending comment reports, from the most recent one (issue #688)",
    ),
  },
});

export const resolveReport = createRoute({
  method: "post",
  path: "/admin/moderation/reports/resolve",
  request: {
    body: jsonContent(resolveReportSchema, "The report to dismiss without action"),
  },
  tags,
  responses: {
    [HttpStatusCodes.NO_CONTENT]: { description: "The report is resolved" },
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: jsonContent(
      createErrorSchema(resolveReportSchema),
      "Invalid body",
    ),
  },
});

export type AdminListRoute = typeof list;
export type AdminHideRoute = typeof hide;
export type AdminUnhideRoute = typeof unhide;
export type AdminListReportsRoute = typeof listReports;
export type AdminResolveReportRoute = typeof resolveReport;
