import { AppRouteHandler } from "../../lib/types";
import type { BasicOsmType } from "@bloknote/common";
import * as HttpStatusCodes from "../../http-status-codes.ts";

import {
  OsmAuthorsRoute,
  OsmBookmarksRoute,
  OsmCommentReportsRoute,
  OsmCommentsRoute,
  OsmRatingsRoute,
  OsmSummaryRoute,
  OsmTicksBatchRoute,
  OsmTicksQueryRoute,
  OsmTicksRoute,
} from "./osm.routes";

import * as authorsRepository from "../../../repositories/osm/authors.repository.ts";
import * as commentsRepository from "../../../repositories/osm/comments.repository.ts";
import * as moderationRepository from "../../../repositories/osm/moderation.repository.ts";
import * as ticksRepository from "../../../repositories/osm/ticks.repository.ts";
import * as bookmarksRepository from "../../../repositories/osm/bookmarks.repository.ts";
import * as ratingsRepository from "../../../repositories/osm/ratings.repository.ts";
import * as summaryRepository from "../../../repositories/osm/summary.repository.ts";

export const summary: AppRouteHandler<OsmSummaryRoute> = async (c) => {
  const { osm_type, osm_id } = c.req.valid("param");

  const summary = summaryRepository.getSummary(osm_type, osm_id);

  return c.json(
    {
      ratings: {
        count: summary.ratings_count,
        average: summary.ratings_average,
      },
      bookmarks: { count: summary.bookmarks_count },
      ticks: { count: summary.ticks_count },
      comments: { count: summary.comments_count },
    },
    HttpStatusCodes.OK,
  );
};

export const comments: AppRouteHandler<OsmCommentsRoute> = async (c) => {
  const { osm_type, osm_id } = c.req.valid("param");

  const comments = commentsRepository.list(osm_type, osm_id);

  return c.json(comments, HttpStatusCodes.OK);
};

export const ticks: AppRouteHandler<OsmTicksRoute> = async (c) => {
  const { osm_type, osm_id } = c.req.valid("param");

  const ticks = ticksRepository.list(osm_type, osm_id);

  return c.json(ticks, HttpStatusCodes.OK);
};

export const ticksBatch: AppRouteHandler<OsmTicksBatchRoute> = async (c) => {
  const { subjects } = c.req.valid("json");

  const ticks = ticksRepository.listBySubjects(
    subjects.map(({ type, id }) => ({ osm_type: type, osm_id: id })),
  );

  return c.json(ticks, HttpStatusCodes.OK);
};

/** The OSM references of `filter[element]`, like `n1637484,w16373838` (issue #608) */
function parseElementFilter(filter: string): { osm_type: BasicOsmType; osm_id: number }[] {
  return filter.split(",").map((ref) => {
    const trimmed = ref.trim();
    const osm_type: BasicOsmType =
      trimmed[0]!.toLowerCase() === "n" ? "node" : trimmed[0]!.toLowerCase() === "w" ? "way" : "relation";
    return { osm_type, osm_id: Number(trimmed.slice(1)) };
  });
}

export const ticksQuery: AppRouteHandler<OsmTicksQueryRoute> = async (c) => {
  const { "filter[element]": filter, cursor, limit } = c.req.valid("query");

  const page = ticksRepository.listBySubjectsPage(parseElementFilter(filter), { cursor, limit });

  return c.json(page, HttpStatusCodes.OK);
};

export const bookmarks: AppRouteHandler<OsmBookmarksRoute> = async (c) => {
  const { osm_type, osm_id } = c.req.valid("param");

  const bookmarks = bookmarksRepository.list(osm_type, osm_id);

  return c.json(bookmarks, HttpStatusCodes.OK);
};

export const ratings: AppRouteHandler<OsmRatingsRoute> = async (c) => {
  const { osm_type, osm_id } = c.req.valid("param");

  const ratings = ratingsRepository.list(osm_type, osm_id);

  return c.json(ratings, HttpStatusCodes.OK);
};

/** The subset of the given DIDs that authored at least one Bloknote record (issue #596) */
export const authors: AppRouteHandler<OsmAuthorsRoute> = async (c) => {
  const { dids } = c.req.valid("query");

  const found = authorsRepository.existingAuthors(
    dids
      .split(",")
      .map((did) => did.trim())
      .filter(Boolean),
  );

  return c.json({ authors: found }, HttpStatusCodes.OK);
};

/** Stores a report about a community comment (issue #688): the snapshot comes from the indexed
 * comment itself, so the moderation queue is self-contained */
export const commentReports: AppRouteHandler<OsmCommentReportsRoute> = async (c) => {
  const { uri, reason, reporter } = c.req.valid("json");

  const comment = commentsRepository.getByUri(uri);
  if (!comment) return c.body(null, HttpStatusCodes.NOT_FOUND);

  moderationRepository.createReport({
    uri,
    author: comment.author,
    text: comment.text,
    osm_type: comment.osm_type,
    osm_id: comment.osm_id,
    reporter: reporter ?? null,
    reason: reason ?? null,
  });

  return c.body(null, HttpStatusCodes.NO_CONTENT);
};
