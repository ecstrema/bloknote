import type { AppRouteHandler } from "../../lib/types";
import * as HttpStatusCodes from "../../http-status-codes.ts";

import {
  AdminHideRoute,
  AdminListReportsRoute,
  AdminListRoute,
  AdminResolveReportRoute,
  AdminUnhideRoute,
} from "./moderation.routes";

import * as moderationRepository from "../../../repositories/osm/moderation.repository.ts";

export const list: AppRouteHandler<AdminListRoute> = async (c) =>
  c.json(
    {
      comments: moderationRepository.listHiddenComments(),
      authors: moderationRepository.listHiddenAuthors(),
    },
    HttpStatusCodes.OK,
  );

export const hide: AppRouteHandler<AdminHideRoute> = async (c) => {
  const { uri, did } = c.req.valid("json");

  if (uri) moderationRepository.hideComment(uri);
  else moderationRepository.hideAuthor(did!);

  return c.body(null, HttpStatusCodes.NO_CONTENT);
};

export const unhide: AppRouteHandler<AdminUnhideRoute> = async (c) => {
  const { uri, did } = c.req.valid("json");

  if (uri) moderationRepository.unhideComment(uri);
  else moderationRepository.unhideAuthor(did!);

  return c.body(null, HttpStatusCodes.NO_CONTENT);
};

export const listReports: AppRouteHandler<AdminListReportsRoute> = async (c) =>
  c.json(moderationRepository.listPendingReports(), HttpStatusCodes.OK);

export const resolveReport: AppRouteHandler<AdminResolveReportRoute> = async (c) => {
  const { id } = c.req.valid("json");
  moderationRepository.resolveReport(id);
  return c.body(null, HttpStatusCodes.NO_CONTENT);
};
