import { z } from "zod";

const EnvSchema = z.object({
  // Common
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  DATABASE_PATH: z.string().default("db.sqlite"),

  // API
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  API_BASE_PATH: z.string().default("/v1"),

  // Aggregator
  CURSOR_STORE_ID: z.string().default("bloknote-aggregator"),
  JETSTREAM_URL: z.url().default("https://jetstream.us-east.bsky.network"),
  JETSTREAM_API_KEY: z.string().optional(),

  // Moderation (issue #447): bearer token of the admin moderation endpoints. When unset, the
  // moderation is unconfigured and the endpoints answer 503.
  ADMIN_TOKEN: z.string().min(1).optional(),
});

const { data: ENV, error } = EnvSchema.safeParse(Bun.env);

if (error) {
  console.error("❌ Invalid environment variables:");
  console.error(JSON.stringify(z.treeifyError(error), null, 2));
  process.exit(1);
}

function normalizeBasePath(path: string): string {
  const normalized = `/${path.replace(/^\/+|\/+$/g, "")}`;

  return normalized === "/" ? "" : normalized;
}

export const env = {
  ...ENV,
  API_BASE_PATH: normalizeBasePath(ENV.API_BASE_PATH),
} as const;
