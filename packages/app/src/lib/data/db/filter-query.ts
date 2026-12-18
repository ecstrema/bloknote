import type { SearchFilters } from "./types.js";

export function toMatchQuery(query: string): string | undefined {
  const tokens = query.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (tokens.length === 0) return;
  return tokens.map((token) => `"${token}"*`).join(" ");
}

function tagPath(key: string): string {
  return `$.tags."${key.replaceAll('"', "")}"`;
}

export function buildFilterQuery(
  filters: SearchFilters,
  columns: "slug" | "slug, data" = "slug",
): { sql: string; bind: (string | number)[] } | undefined {
  const where: string[] = [];
  const bind: (string | number)[] = [];

  const match = toMatchQuery(filters.text);
  if (match) {
    where.push("slug IN (SELECT slug FROM places WHERE places MATCH ?)");
    bind.push(match);
  }
  if (filters.types.length > 0) {
    where.push(`type IN (${filters.types.map(() => "?").join(", ")})`);
    bind.push(...filters.types);
  }
  if (filters.gradeMin !== undefined) {
    where.push("grade_ref >= ?");
    bind.push(filters.gradeMin);
  }
  if (filters.gradeMax !== undefined) {
    where.push("grade_ref <= ?");
    bind.push(filters.gradeMax);
  }
  if (filters.discipline) {
    where.push("instr(',' || discipline || ',', ',' || ? || ',') > 0");
    bind.push(filters.discipline);
  }
  if (filters.within) {
    where.push("substr(slug, 1, ?) = ?");
    bind.push(filters.within.length + 1, `${filters.within}/`);
  }
  if (filters.ungraded) where.push("grade_ref IS NULL");
  if (filters.gyms) where.push("type = 'gym'");
  if (filters.styles.length > 0) {
    const parsedStyles = new Set([
      "sport",
      "viaferrata",
      "trad",
      "mixed",
      "unknown",
      "boulder",
      "ice",
      "aid",
      "dry",
      "toprope",
      "deepwater",
    ]);
    where.push(
      `(${filters.styles
        .map((style) =>
          parsedStyles.has(style)
            ? "instr(',' || stat_style || ',', ',' || ? || ',') > 0"
            : "(json_extract(data, ?) = 'yes' OR CAST(json_extract(data, ?) AS REAL) > 0 OR json_extract(data, ?) IS NOT NULL)",
        )
        .join(" OR ")})`,
    );
    bind.push(
      ...filters.styles.flatMap((style) =>
        parsedStyles.has(style)
          ? [style]
          : [tagPath(`climbing:${style}`), tagPath(`climbing:${style}`), tagPath(`climbing:grade:${style}`)],
      ),
    );
  }
  for (const { key, value, op } of filters.tags) {
    const path = tagPath(key);
    if (!value) {
      where.push("json_extract(data, ?) IS NOT NULL");
      bind.push(path);
    } else if (!op || op === "=") {
      where.push("json_extract(data, ?) = ?");
      bind.push(path, value);
    } else if (op === "!=") {
      where.push("json_extract(data, ?) IS NOT NULL AND json_extract(data, ?) != ?");
      bind.push(path, path, value);
    } else if (op === "~") {
      where.push("json_extract(data, ?) LIKE '%' || ? || '%'");
      bind.push(path, value);
    } else {
      where.push(`CAST(json_extract(data, ?) AS REAL) ${op} CAST(? AS REAL)`);
      bind.push(path, value);
    }
  }
  if (filters.mineRefs && filters.mineRefs.length > 0) {
    const chunks: string[] = [];
    const chunkSize = 800;
    for (let index = 0; index < filters.mineRefs.length; index += chunkSize) {
      const chunk = filters.mineRefs.slice(index, index + chunkSize);
      chunks.push(`osm_ref IN (${chunk.map(() => "?").join(", ")})`);
      bind.push(...chunk);
    }
    where.push(`(${chunks.join(" OR ")})`);
  }
  if (filters.length !== undefined) {
    where.push(`CAST(json_extract(data, ?) AS REAL) ${filters.length.op} ?`);
    bind.push(tagPath("climbing:length"), filters.length.value);
  }
  if (where.length === 0) return;
  return { sql: `SELECT ${columns} FROM elements WHERE ${where.join(" AND ")}`, bind };
}
