import type { SqlJsStatic } from "sql.js";
import {
  catalogSchema,
  MAX_SNAPSHOT_BYTES,
  type Catalog,
} from "./catalog-format";
export function validateSqlite(
  SQL: SqlJsStatic,
  bytes: Uint8Array,
  version: number,
): Catalog {
  if (
    bytes.byteLength > MAX_SNAPSHOT_BYTES ||
    new TextDecoder().decode(bytes.slice(0, 16)) !== "SQLite format 3\0"
  )
    throw new Error("Invalid SQLite bytes");
  const db = new SQL.Database(bytes);
  try {
    db.run("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;");
    const objects = db.exec(
      "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name",
    )[0]?.values;
    const expectedObjects = [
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
    if (JSON.stringify(objects) !== JSON.stringify(expectedObjects))
      throw new Error("Unexpected SQLite schema");
    if (
      db.exec("PRAGMA integrity_check")[0]?.values[0]?.[0] !== "ok" ||
      db.exec("PRAGMA user_version")[0]?.values[0]?.[0] !== 1
    )
      throw new Error("Invalid SQLite integrity/version");
    const metadata = db.exec("SELECT key,value FROM metadata ORDER BY key")[0]
      ?.values;
    if (
      JSON.stringify(metadata) !==
      JSON.stringify([
        ["schemaVersion", "1"],
        ["version", String(version)],
      ])
    )
      throw new Error("Snapshot metadata mismatch");
    const rows =
      db.exec("SELECT id,document FROM games ORDER BY id")[0]?.values ?? [];
    const games = rows.map(([id, json]) => {
      const game = JSON.parse(String(json));
      if (game.id !== id) throw new Error("Game identity mismatch");
      return game;
    });
    return catalogSchema.parse({ schemaVersion: 1, games });
  } finally {
    db.close();
  }
}
