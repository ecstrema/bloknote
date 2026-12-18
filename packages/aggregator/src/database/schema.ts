import { z } from "@hono/zod-openapi";

const ratingSchema = z.number().min(0).max(120).openapi({
  example: 75,
  description:
    "Rating from 0 (no stars) to 120 (full rating). 120 is divisible by 3, 4, 5, 6, 8, and 10, so it adapts to those star systems without rounding.",
});

const selectAtprotoIdentitySchema = z.object({
  uri: z.string().openapi({
    example:
      "at://did:plc:aghfb2367fbwf67gfsf/org.bloknote.osm.bookmark/3n3rpklujbn2a",
  }),
  cid: z.string().openapi({
    example: "bafyreicbulm5tvaqevsmuaiujd4re2omgsus4q6uyelrxmwky2lgnpexja",
  }),
  author: z.string().openapi({
    example: "did:plc:aghfb2367fbwf67gfsf",
  }),
});

const selectAtprotoTimestampsSchema = z.object({
  created_at: z.iso.datetime(),
  indexed_at: z.iso.datetime(),
});

const selectAtprotoRecordSchema = selectAtprotoIdentitySchema.extend(
  selectAtprotoTimestampsSchema.shape,
);

export const selectCommentsSchema = z.object({
  ...selectAtprotoIdentitySchema.shape,
  text: z.string().max(10000).openapi({
    example: "Comment body",
  }),
  ...selectAtprotoTimestampsSchema.shape,
});

const ascentOutcomeSchema = z.enum(["send", "attempt"]);

const sendStyleSchema = z.enum(["redpoint", "onsight", "flash", "pinkpoint"]);

const attemptStyleSchema = z.enum(["to top", "bailed"]);

const ascentInfoSchema = z.enum(["toprope", "solo", "dab"]);

export const selectTicksSchema = z.object({
  ...selectAtprotoIdentitySchema.shape,

  subject: z
    .object({
      type: z.enum(["node", "way", "relation"]),
      id: z.number().int().positive(),
    })
    .nullable(),

  outcome: ascentOutcomeSchema.nullable(),
  send_style: sendStyleSchema.nullable(),
  attempt_style: attemptStyleSchema.nullable(),

  hangs: z.number().int().min(1).nullable(),

  ascent_info: z.array(ascentInfoSchema).nullable(),

  comment: z.string().max(3000).nullable(),
  name: z.string().max(300).nullable(),
  grade: z.string().max(40).nullable(),

  location_hint: z.array(z.string().max(300)).max(50).nullable(),

  climbed_at: z.iso.datetime().nullable(),

  ...selectAtprotoTimestampsSchema.shape,
});

export const selectBookmarksSchema = selectAtprotoRecordSchema;

export const selectRatingsSchema = z.object({
  ...selectAtprotoIdentitySchema.shape,
  rating: ratingSchema,
  ...selectAtprotoTimestampsSchema.shape,
});

export const selectSummarySchema = z.object({
  ratings: z.object({
    count: z.number().min(0).openapi({
      example: 63,
    }),
    average: ratingSchema.nullable(),
  }),
  bookmarks: z.object({
    count: z.number().min(0).openapi({
      example: 16,
    }),
  }),
  comments: z.object({
    count: z.number().min(0).openapi({
      example: 4,
    }),
  }),
  ticks: z.object({
    count: z.number().min(0).openapi({
      example: 37,
    }),
  }),
});
