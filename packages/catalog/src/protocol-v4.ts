import { z } from "zod";
import { MANIFEST_MAX_BYTES_V3, manifestBytesV3, manifestV3Schema, sha256V3, type ManifestV3 } from "./protocol-v3";
import { canonicalBytesV3, parseJsonV3, validateJsonV3 } from "./strict-json-v3";

/**
 * Catalog protocol 4: the strict core plus named, versioned extras, in one manifest.
 *
 * - `core` is a complete protocol 3 manifest, unchanged. Apps check it exactly as before (signatures,
 *   policy, rollback), so an unknown or malformed core field still refuses the catalog.
 * - `extras` carry other content types. An app skips a name or version it does not know and strictly checks
 *   the ones it does. A refused extra never costs the app its core.
 *
 * This envelope is NOT signed itself and proves nothing. The core carries its own signatures, and every extra's
 * `manifest` must carry a release-key signature over its own domain string, product and version floor. An
 * extra that only makes sense for one exact core release must name that core approval inside its signed payload.
 */
export const MANIFEST_PATH_V4 = "/v4/catalog/manifest";
export const MAX_EXTRAS_V4 = 16;
export const EXTRA_MAX_BYTES_V4 = 64 * 1024;
export const MANIFEST_MAX_BYTES_V4 = MANIFEST_MAX_BYTES_V3 + (MAX_EXTRAS_V4 + 1) * EXTRA_MAX_BYTES_V4;

/** `mods@1`: the signed mods manifest (`protocol-mods`), exactly as served at /v3/mods/manifest.json. */
export const MODS_EXTRA_V4 = { name: "mods", version: 1 } as const;

const object = z.custom<Record<string, unknown>>(
  (value) => typeof value === "object" && value !== null && !Array.isArray(value), "Expected an object");
export const extraV4Schema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  version: z.number().int().min(1).max(1000),
  /** Opaque here: only the reader of this name and version may interpret it. */
  manifest: object,
}).strict();
const key = (extra: { name: string; version: number }) => `${extra.name}@${extra.version}`;
export const manifestV4Schema = z.object({
  protocolVersion: z.literal(4),
  core: manifestV3Schema,
  extras: z.array(extraV4Schema).max(MAX_EXTRAS_V4)
    .refine((extras) => new Set(extras.map(key)).size === extras.length, "Duplicate extra"),
}).strict();
export type ExtraV4 = z.infer<typeof extraV4Schema>;
export type ManifestV4 = { protocolVersion: 4; core: ManifestV3; extras: ExtraV4[] };

function bounded(input: unknown): ManifestV4 {
  const value = validateJsonV3(manifestV4Schema, input, MANIFEST_MAX_BYTES_V4);
  manifestBytesV3(value.core);
  for (const extra of value.extras) canonicalBytesV3(extraV4Schema, extra, EXTRA_MAX_BYTES_V4);
  return value;
}
/** Structure and size only; nothing here authenticates a signature. */
export function parseManifestV4(input: string | Uint8Array): ManifestV4 {
  return bounded(parseJsonV3(input, MANIFEST_MAX_BYTES_V4, { core: MANIFEST_MAX_BYTES_V3 }));
}
export function manifestBytesV4(input: unknown): Uint8Array {
  return canonicalBytesV3(manifestV4Schema, bounded(input), MANIFEST_MAX_BYTES_V4);
}
export async function manifestEtagV4(input: unknown): Promise<string> {
  return `"${await sha256V3(manifestBytesV4(input))}"`;
}
/** The signed manifest of the extra this caller knows, or null when the catalog does not carry it. */
export function findExtraV4(extras: readonly ExtraV4[], wanted: { name: string; version: number }): Record<string, unknown> | null {
  return extras.find((extra) => key(extra) === key(wanted))?.manifest ?? null;
}
