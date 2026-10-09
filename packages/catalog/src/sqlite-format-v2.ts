import type { SqlJsStatic } from "sql.js";
import { canonical, MAX_SNAPSHOT_BYTES } from "./catalog-format";
import { parseCatalogV2, type CatalogV2 } from "./catalog-format-v2";
const objects = [
  [
    "table",
    "games",
    "games",
    "CREATE TABLE games (id TEXT PRIMARY KEY, document TEXT NOT NULL)",
  ],
  [
    "table",
    "metadata",
    "metadata",
    "CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  ],
  ["index", "sqlite_autoindex_games_1", "games", null],
  ["index", "sqlite_autoindex_metadata_1", "metadata", null],
];
function checkVersion(version: number) {
  if (!Number.isSafeInteger(version) || version < 1)
    throw new Error("Invalid snapshot version");
}
export function validateSqliteV2(
  SQL: SqlJsStatic,
  bytes: Uint8Array,
  version: number,
): CatalogV2 {
  checkVersion(version);
  if (
    bytes.byteLength > MAX_SNAPSHOT_BYTES ||
    new TextDecoder().decode(bytes.slice(0, 16)) !== "SQLite format 3\0"
  )
    throw new Error("Invalid SQLite bytes");
  const db = new SQL.Database(bytes);
  try {
    db.run("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;");
    if (
      JSON.stringify(
        db.exec(
          "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name",
        )[0]?.values,
      ) !== JSON.stringify(objects)
    )
      throw new Error("Unexpected SQLite schema");
    if (
      db.exec("PRAGMA integrity_check")[0]?.values[0]?.[0] !== "ok" ||
      db.exec("PRAGMA user_version")[0]?.values[0]?.[0] !== 2
    )
      throw new Error("Invalid SQLite integrity/version");
    if (
      JSON.stringify(
        db.exec("SELECT key,value FROM metadata ORDER BY key")[0]?.values,
      ) !==
      JSON.stringify([
        ["schemaVersion", "2"],
        ["version", String(version)],
      ])
    )
      throw new Error("Snapshot metadata mismatch");
    const games = (
      db.exec("SELECT id,document FROM games ORDER BY id")[0]?.values ?? []
    ).map(([id, json]) => {
      if (typeof json !== "string") throw new Error("Invalid game document");
      const game = JSON.parse(json);
      if (game?.id !== id) throw new Error("Game identity mismatch");
      return game;
    });
    return parseCatalogV2(JSON.stringify({ schemaVersion: 2, games }));
  } finally {
    db.close();
  }
}
export function buildSqliteV2(
  SQL: SqlJsStatic,
  catalog: CatalogV2,
  version: number,
): Uint8Array {
  checkVersion(version);
  // Bound the supplied source before parsing/defaults or allocating a database.
  const parsed = parseCatalogV2(JSON.stringify(catalog));
  const db = new SQL.Database();
  let bytes: Uint8Array;
  try {
    db.run(
      "PRAGMA user_version=2; CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE games (id TEXT PRIMARY KEY, document TEXT NOT NULL);",
    );
    db.run("INSERT INTO metadata VALUES (?, ?), (?, ?)", [
      "schemaVersion",
      "2",
      "version",
      String(version),
    ]);
    for (const game of [...parsed.games].sort((a, b) =>
      a.id.localeCompare(b.id, "en"),
    ))
      db.run("INSERT INTO games VALUES (?, ?)", [game.id, canonical(game)]);
    bytes = db.export();
  } finally {
    db.close();
  }
  validateSqliteV2(SQL, bytes, version);
  return bytes;
}
