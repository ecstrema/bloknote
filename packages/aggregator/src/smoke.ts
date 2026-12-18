/** Smoke test of the DID lookup (issue #596) and the moderation (issue #447) endpoints.
 * Run with: bun run src/smoke.ts (DATABASE_PATH and ADMIN_TOKEN are defaulted below, before the
 * imports that read them; the client resolves DATABASE_PATH relative to src/database). */
process.env.DATABASE_PATH ??= "smoke.sqlite";
process.env.ADMIN_TOKEN ??= "secret";

import { rmSync } from "node:fs";

// A fresh database on every run: the seed below would hit UNIQUE constraints otherwise
for (const suffix of ["", "-wal", "-shm"]) {
  rmSync(`${import.meta.dir}/database/${process.env.DATABASE_PATH}${suffix}`, { force: true });
}

await import("./database/migrate");
const app = (await import("./api")).default;
const { db } = await import("./database/client");
const { unhideAuthor, unhideComment } = await import("./repositories/osm/moderation.repository");

const base = process.env.API_BASE_PATH || "/v1";
const json = async (response: Response) => {
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};

// Seed: two authors, comments on the same cliff, one rating
db.run(`INSERT INTO comments (uri, cid, author, osm_type, osm_id, text, created_at) VALUES
  ('at://did:plc:alice/org.bloknote.osm.comment/1', 'c1', 'did:plc:alice', 'node', 42, 'great', '2026-01-01T00:00:00Z'),
  ('at://did:plc:bob/org.bloknote.osm.comment/2', 'c2', 'did:plc:bob', 'node', 42, 'meh', '2026-01-02T00:00:00Z')`);
db.run(`INSERT INTO ratings (uri, cid, author, osm_type, osm_id, rating, created_at) VALUES
  ('at://did:plc:carol/org.bloknote.osm.rating/3', 'c3', 'did:plc:carol', 'node', 42, 75, '2026-01-03T00:00:00Z')`);

// --- Author lookup (issue #596)
console.log("authors:", await json(await app.request(`${base}/authors?dids=did:plc:alice,did:plc:unknown`)));
console.log("authors invalid:", await json(await app.request(`${base}/authors?dids=nope`)));

// --- moderation auth (issue #447)
console.log("admin no token:", await json(await app.request(`${base}/admin/moderation`)));
console.log("admin bad token:", await json(await app.request(`${base}/admin/moderation`, { headers: { authorization: "Bearer wrong" } })));
const admin = { authorization: "Bearer secret", "content-type": "application/json" };

// Hide a single comment, then a whole author
console.log("hide comment:", await json(await app.request(`${base}/admin/moderation/hide`, { method: "POST", headers: admin, body: JSON.stringify({ uri: "at://did:plc:bob/org.bloknote.osm.comment/2" }) })));
console.log("hide author:", await json(await app.request(`${base}/admin/moderation/hide`, { method: "POST", headers: admin, body: JSON.stringify({ did: "did:plc:alice" }) })));
console.log("hide invalid:", await json(await app.request(`${base}/admin/moderation/hide`, { method: "POST", headers: admin, body: JSON.stringify({ uri: "x", did: "y" }) })));

console.log("hidden list:", await json(await app.request(`${base}/admin/moderation`, { headers: admin })));

// The public comments and the comment count must exclude both (the summary is `/osm/{type}/{id}`)
console.log("comments:", await json(await app.request(`${base}/osm/node/42/comments`)));
console.log("summary:", await json(await app.request(`${base}/osm/node/42`)));

// Unhide restores everything
unhideAuthor("did:plc:alice");
unhideComment("at://did:plc:bob/org.bloknote.osm.comment/2");
console.log("after unhide:", await json(await app.request(`${base}/osm/node/42/comments`)));

export {};
