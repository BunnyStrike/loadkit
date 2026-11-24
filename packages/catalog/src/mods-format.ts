import { z } from "zod";
import { originUrlSchema } from "./catalog-format-v2";
import { canonicalBytesV3, sha256V3 } from "./protocol-v3";

/**
 * Signed mods catalog. Deliberately separate from the v2 catalog / v3 manifest: shipped apps reject
 * those on any unknown field, so mods never extend them. This module only reads from them.
 */
export const MODS_SCHEMA_VERSION = 1;
export const MAX_MOD_ARCHIVE_BYTES = 512 * 1024 * 1024;
export const MAX_MODS_CATALOG_BYTES = 1_500_000;

const BASE_GAME_FOLDERS = ["valve", "valve_hd", "gearbox", "bshift", "cstrike"];

export const MOD_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,48}$/;
const id = z.string().regex(MOD_ID_PATTERN);
/** Path words the operator API uses for its own routes (`/mods/releases/...`, `/mods/sync`); a mod with one of these ids could not be opened. */
export const RESERVED_MOD_IDS = ["releases", "sync"];
const modIdField = id.refine((v) => !RESERVED_MOD_IDS.includes(v), { message: `"${RESERVED_MOD_IDS.join('" and "')}" are reserved and cannot be mod ids` });
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const nonnegative = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positive = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const text = (max: number) => z.string().min(1).max(max);
const httpsUrl = z.string().max(2048).refine((v) => {
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password;
  } catch {
    return false;
  }
}, "Expected an https URL");

/** Relative, normalised, forward-slash path with no `.`/`..`/empty segments. `dir` allows one trailing slash. */
function isRelativeNormalised(value: string, dir: boolean): boolean {
  if (value.length === 0 || value.length > 512 || value.includes("\\") || value.includes("\0")) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  const body = dir && value.endsWith("/") ? value.slice(0, -1) : value;
  return body.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}
const filePath = z.string().refine((v) => isRelativeNormalised(v, false), "Expected a relative normalised path");
const mutablePath = z.string().refine((v) => isRelativeNormalised(v, true), "Expected a relative normalised path");

const folder = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => !/[\\/\0]/.test(v) && v !== "." && v !== "..", "Folder must be a single path segment")
  .refine((v) => !BASE_GAME_FOLDERS.includes(v.toLowerCase()), "Folder collides with a base-game folder");

const unpackSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z
    .object({
      kind: z.literal("nsis"),
      installer: filePath,
      files: z.array(z.object({ path: filePath, size: nonnegative, sha256: sha }).strict()).min(1).max(100_000),
    })
    .strict(),
]);

const artworkEntry = z.object({ url: httpsUrl, sha256: sha, source: text(512) }).strict();

/**
 * Path bases (each field is relative to a different root):
 * - `unpack.installer`: relative to the extracted archive root.
 * - `unpack.files[].path`: relative to the game directory, so it INCLUDES the mod folder prefix
 *   (`Hunger/liblist.gam` for `layout.folder` "Hunger"). Enforced below.
 * - `mutablePaths`: relative to the mod folder (`layout.folder`), without the prefix. Loadkit always adds what Half-Life itself
 *   rewrites (`config.cfg`, `SAVE/`, `custom.hpk`), so these only need listing for older Loadkit versions.
 * - `layout.ignore`: archive members to leave out, each matched against the mod folder (without the prefix) AND against the
 *   archive's top level, so a distributor's readme beside the mod folder can be named (`planetphillip.com.readme.txt`).
 * Both match whole paths, ignoring case; a trailing `/` names a folder. There are no wildcards.
 */
export const modReleaseSchema = z
  .object({
    modId: modIdField,
    releaseId: id,
    title: text(200),
    authors: z.array(text(200)).max(50),
    year: z.number().int().min(1990).max(2100).optional(),
    summary: z.string().max(4000),
    sourcePage: httpsUrl,
    rights: z
      .object({
        mode: z.enum(["link-only", "hosting-allowed"]),
        note: z.string().max(2000),
        grantedBy: text(500).optional(),
        grantedAt: text(64).optional(),
      })
      .strict(),
    download: z
      .object({
        kind: z.literal("origin"),
        originUrl: originUrlSchema,
        sha256: sha,
        byteLength: positive.max(MAX_MOD_ARCHIVE_BYTES),
        format: z.enum(["7z", "zip"]),
      })
      .strict(),
    unpack: unpackSchema,
    layout: z
      .object({ folder, ignore: z.array(text(512)).max(200), maxFiles: positive.max(1_000_000), maxBytes: positive })
      .strict(),
    baseGame: z
      .object({
        key: z.literal("steam:70"),
        engine: z.literal("goldsrc"),
        content: z.object({ os: z.literal("windows"), arch: z.literal("x86") }).strict(),
      })
      .strict(),
    launch: z
      .object({
        // Extra arguments only: Loadkit adds `-game <folder>` (and Steam's `-applaunch 70`) itself, so leave both out.
        args: z.array(z.string().max(512)).max(64),
        display: z
          .object({
            aspect: z.enum(["4:3", "16:10", "16:9"]),
            maxHeight: positive.max(8640),
            restoreAfterExit: z.boolean(),
          })
          .strict()
          .optional(),
      })
      .strict(),
    input: z.enum(["gamepad", "keyboard-mouse"]).optional(),
    mutablePaths: z.array(mutablePath).max(200),
    tested: z
      .array(
        z
          .object({
            platform: z.literal("steamos"),
            archiveSha256: sha,
            engineSha256: sha,
            baseBuildId: text(64),
            proton: z.object({ name: text(64), appId: text(32) }).strict(),
            testedAt: text(64),
            evidenceId: text(128),
          })
          .strict(),
      )
      .max(50),
    artwork: z
      .object({
        cover: artworkEntry.optional(),
        capsule: artworkEntry.optional(),
        hero: artworkEntry.optional(),
        logo: artworkEntry.optional(),
        icon: artworkEntry.optional(),
      })
      .strict(),
  })
  .strict()
  .superRefine((mod, ctx) => {
    if (mod.unpack.kind !== "nsis") return;
    const prefix = `${mod.layout.folder}/`;
    mod.unpack.files.forEach((file, index) => {
      if (!file.path.startsWith(prefix))
        ctx.addIssue({ code: "custom", path: ["unpack", "files", index, "path"], message: `Installer file paths must start with the mod folder "${prefix}"` });
    });
  });
export type ModReleaseV1 = z.infer<typeof modReleaseSchema>;

export const modsCatalogSchema = z
  .object({ schemaVersion: z.literal(MODS_SCHEMA_VERSION), mods: z.array(modReleaseSchema).max(1000) })
  .strict()
  .superRefine((catalog, ctx) => {
    const seen = new Set<string>();
    catalog.mods.forEach((mod, index) => {
      if (seen.has(mod.modId)) ctx.addIssue({ code: "custom", path: ["mods", index, "modId"], message: "Duplicate modId" });
      seen.add(mod.modId);
    });
  });
export type ModsCatalogV1 = z.infer<typeof modsCatalogSchema>;

/** Throws ZodError on any structural violation. */
export function parseModsCatalog(value: unknown): ModsCatalogV1 {
  return modsCatalogSchema.parse(value);
}

/** SHA-256 over the same canonical JSON bytes the v3 protocol signs (key order independent). */
export async function modsCatalogSha256(catalog: ModsCatalogV1): Promise<string> {
  return sha256V3(canonicalBytesV3(modsCatalogSchema, catalog, MAX_MODS_CATALOG_BYTES));
}

/** One `catalog/mods/<id>.json` file: the mod document plus whether it goes into the signed catalog. */
export const modFileSchema = z.object({ published: z.boolean(), mod: modReleaseSchema }).strict();
export type ModFileV1 = z.infer<typeof modFileSchema>;
