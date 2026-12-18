import { cors } from "hono/cors";
import { OpenAPIHono } from "@hono/zod-openapi";
import { requestId } from "hono/request-id";
import { notFound, onError, pinoLogger } from "../middlewares";
import { defaultHook } from "./openapi";

import type { AppBindings } from "./types";

export function createRouter() {
  return new OpenAPIHono<AppBindings>({
    strict: false,
    defaultHook,
  });
}

export default function createApp() {
  const app = createRouter();
  // Public read API consumed by the static app from other origins (issue #484)
  app.use("*", cors());
  app.use(requestId()).use(pinoLogger());

  app.notFound(notFound);
  app.onError(onError);
  return app;
}
