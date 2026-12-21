import { beforeEach, describe, expect, it } from "vitest";
import sqlite3InitModule, { type Database } from "@sqlite.org/sqlite-wasm";
import type { OsmFeature } from "osm-api";
import {
  applyLocalEdits,
  ELEMENT_TABLES_SQL,
  INSERT_ELEMENT_SQL,
  insertDatasetRecord,
  LOCAL_EDITS_TABLE_SQL,
  writeElement,
} from "./dataset-rows.js";
import type { LocalEdit } from "./types.js";

const sqlite3 = await sqlite3InitModule();

const node = (id: number, name: string): OsmFeature => ({
  type: "node",
  id,
  lat: 45,
  lon: 6,
  version: 1,
  changeset: 0,
  timestamp: "",
  uid: 0,
  user: "",
  tags: { name, climbing: "boulder" },
});
const edit = (slug: string, feature: OsmFeature | null, id: number): LocalEdit => [slug, feature, `node-${id}`];

let db: Database;
const rows = () => Object.fromEntries(db.selectArrays("SELECT slug, data FROM elements ORDER BY slug"));
const names = () => db.selectValues("SELECT name FROM places ORDER BY name");

describe("local edits on top of the dataset", () => {
  beforeEach(() => {
    db = new sqlite3.oo1.DB(":memory:");
    db.exec(LOCAL_EDITS_TABLE_SQL);
    db.exec(ELEMENT_TABLES_SQL);
    const insertElement = db.prepare(INSERT_ELEMENT_SQL);
    const insertPlace = db.prepare("INSERT INTO places (name, slug) VALUES (?, ?)");
    for (const [slug, feature] of [
      ["fr/n1", node(1, "Alpha")],
      ["fr/n2", node(2, "Beta")],
    ] as const) {
      insertDatasetRecord(slug, feature, JSON.stringify(feature), insertElement, insertPlace);
    }
    insertElement.finalize();
    insertPlace.finalize();
  });

  it("goes back to the exact dataset when every edit is discarded", () => {
    const dataset = rows();
    // An edit, a deletion, a creation, and an edit the pending list lost (a reload dropped it)
    writeElement(db, "fr/n1", node(1, "Alpha edited"));
    writeElement(db, "fr/n2", null);
    writeElement(db, "fr/n-1", node(-1, "Created"));
    writeElement(db, "fr/n1", node(1, "Alpha edited twice"));
    expect(names()).toEqual(["Alpha edited twice", "Created"]);

    applyLocalEdits(db, [], "sync");
    expect(rows()).toEqual(dataset);
    expect(names()).toEqual(["Alpha", "Beta"]);
  });

  it("holds the dataset plus exactly the pending edits after a sync", () => {
    writeElement(db, "fr/n1", node(1, "Stale edit"));
    writeElement(db, "fr/n2", null);
    const touched = applyLocalEdits(
      db,
      [edit("fr/n2", node(2, "Beta edited"), 2), edit("fr/n-1", node(-1, "New"), -1)],
      "sync",
    );
    expect(names()).toEqual(["Alpha", "Beta edited", "New"]);
    expect(touched.sort()).toEqual(["fr/n-1", "fr/n1", "fr/n2"]);
    // Syncing again changes nothing, and discarding still finds the dataset
    applyLocalEdits(db, [edit("fr/n2", node(2, "Beta edited"), 2), edit("fr/n-1", node(-1, "New"), -1)], "sync");
    expect(names()).toEqual(["Alpha", "Beta edited", "New"]);
    applyLocalEdits(db, [], "sync");
    expect(names()).toEqual(["Alpha", "Beta"]);
  });

  it("leaves another element alone when its slug was reused (issue #585)", () => {
    applyLocalEdits(db, [edit("fr/n1", null, 99), edit("fr/n2", node(98, "Other"), 98)], "sync");
    expect(names()).toEqual(["Alpha", "Beta"]);
  });

  it("keeps pushed edits as the new dataset rows", () => {
    writeElement(db, "fr/n1", node(1, "Pushed"));
    writeElement(db, "fr/n-1", node(-1, "Created"));
    writeElement(db, "fr/n2", node(2, "Still pending"));
    // The push gave the creation its real id
    applyLocalEdits(db, [edit("fr/n1", node(1, "Pushed"), 1), edit("fr/n-1", node(3, "Created"), 3)], "accept");
    applyLocalEdits(db, [], "sync");
    expect(names()).toEqual(["Beta", "Created", "Pushed"]);
  });
});
