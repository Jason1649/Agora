// Export and restore of every table, page by page, over the same SQL boundary as
// the service. Portable: D1 and SQLite both serve these queries.
import type { Query, Row } from "./room.ts";

// Small pages for tables whose rows can be large.
const pageSize: Record<string, number> = {
  attachments: 2,
  posts: 50,
  notes: 100,
};
export const pageOf = (table: string) => pageSize[table] ?? 200;

// Tables are discovered, never listed by hand, so a new one cannot be missed.
// Posts come late so that rows referring to a post never outlive it in a live
// export, and sqlite_sequence last so that restored ids are never reused.
export async function tables(db: Query): Promise<string[]> {
  const rows = await db(
    "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
  );
  const names = rows
    .map((r) => r.name as string)
    .filter((n) => !/^(sqlite_|_cf_|d1_)/.test(n));
  const late = (n: string) => Number(n === "posts");
  names.sort((a, b) => late(a) - late(b));
  if (rows.some((r) => r.name === "sqlite_sequence"))
    names.push("sqlite_sequence");
  return names;
}

async function known(db: Query, table: string) {
  if (!(await tables(db)).includes(table)) throw Error("Unknown table");
  return '"' + table.replaceAll('"', '""') + '"';
}

export async function page(db: Query, table: string, after = 0) {
  const name = await known(db, table);
  const rows = await db(
    "SELECT rowid AS _rowid,* FROM " +
      name +
      " WHERE rowid>? ORDER BY rowid LIMIT ?",
    after,
    pageOf(table),
  );
  return {
    rows,
    after: rows.length === pageOf(table) ? Number(rows.at(-1)!._rowid) : null,
  };
}

// Insert exported rows, keeping their rowids. Repeating a row replaces it.
export async function insert(db: Query, table: string, rows: Row[]) {
  const name = await known(db, table);
  // `name` is a quoted identifier of a table that exists.
  const columns = new Set(
    (await db("PRAGMA table_info(" + name + ")")).map((c) => c.name as string),
  );
  for (const { _rowid, ...row } of rows) {
    const keys = Object.keys(row);
    if (keys.some((k) => !columns.has(k))) throw Error("Unknown column");
    // sqlite_sequence has no unique key, so replace by table name.
    if (table === "sqlite_sequence")
      await db("DELETE FROM sqlite_sequence WHERE name=?", row.name);
    await db(
      "INSERT OR REPLACE INTO " +
        name +
        "(rowid," +
        keys.map((k) => '"' + k + '"').join(",") +
        ") VALUES(?" +
        ",?".repeat(keys.length) +
        ")",
      _rowid,
      ...keys.map((k) => row[k]),
    );
  }
}

const hex = (b: ArrayBuffer) =>
  Array.from(new Uint8Array(b), (n) => n.toString(16).padStart(2, "0")).join(
    "",
  );
// A chain over lines, so a dump of any size is checked without holding it.
export const chain = async (prior: string, line: string) =>
  hex(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(prior + "\n" + line),
    ),
  );

export type Source = {
  tables(): Promise<string[]>;
  page(
    table: string,
    after: number,
  ): Promise<{ rows: Row[]; after: number | null }>;
};
export const source = (db: Query): Source => ({
  tables: () => tables(db),
  page: (t, after) => page(db, t, after),
});

// One JSON object per line: a header, the rows, then counts and a digest.
export async function* dump(from: Source): AsyncGenerator<string> {
  const names = await from.tables();
  let sum = "";
  const counts: Record<string, number> = {};
  const emit = async (value: unknown) => {
    const line = JSON.stringify(value);
    sum = await chain(sum, line);
    return line;
  };
  yield await emit({ agora: 1, tables: names });
  for (const table of names) {
    counts[table] = 0;
    let after: number | null = 0;
    while (after !== null) {
      const next: Awaited<ReturnType<Source["page"]>> = await from.page(
        table,
        after,
      );
      for (const row of next.rows) {
        counts[table]++;
        yield await emit({ table, row });
      }
      after = next.after;
    }
  }
  yield JSON.stringify({ end: true, counts, sha256: sum });
}

// Reads a dump, calling `row` for each, and fails on truncation or alteration.
export async function scan(
  lines: AsyncIterable<string>,
  row: (table: string, row: Row) => Promise<void> = async () => {},
) {
  let sum = "",
    header: { agora: number; tables: string[] } | undefined,
    end: { counts: Record<string, number>; sha256: string } | undefined;
  const counts: Record<string, number> = {};
  for await (const line of lines) {
    if (!line) continue;
    if (end) throw Error("Data after the end of the dump");
    const value = JSON.parse(line);
    if (value.end) {
      end = value;
      continue;
    }
    sum = await chain(sum, line);
    if (!header) {
      if (value.agora !== 1) throw Error("Not an Agora dump");
      header = value;
      for (const t of value.tables) counts[t] = 0;
      continue;
    }
    if (!Object.hasOwn(counts, value.table)) throw Error("Unlisted table");
    counts[value.table]++;
    await row(value.table, value.row);
  }
  if (!header || !end) throw Error("Dump is incomplete");
  if (
    end.sha256 !== sum ||
    JSON.stringify(end.counts) !== JSON.stringify(counts)
  )
    throw Error("Dump does not match its digest");
  return { tables: header.tables, counts, sha256: sum };
}

// Restore into a database that has the schema and no rows. Verifies first when
// given a way to read the dump twice.
export async function restore(db: Query, read: () => AsyncIterable<string>) {
  const checked = await scan(read());
  const present = await tables(db);
  for (const t of checked.tables)
    if (!present.includes(t) && checked.counts[t])
      throw Error("Target lacks table " + t);
  for (const t of present) {
    const [r] = await db('SELECT COUNT(*) n FROM "' + t + '"');
    if (r.n) throw Error("Target is not empty: " + t);
  }
  await scan(read(), (table, row) => insert(db, table, [row]));
  return checked;
}
