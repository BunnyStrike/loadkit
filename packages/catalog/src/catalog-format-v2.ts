import { z } from "zod";
import {
  publicGameSchema,
  publicRecipeSchema,
  MAX_SOURCE_BYTES,
  MAX_SNAPSHOT_BYTES,
  MAX_REVOKED_RECIPE_IDS,
  POLICY_LIFETIME_MS,
} from "./catalog-format";
import { recipeSchema, recipeStatus } from "./domain";
import { fileStepSchemas } from "./file-steps";

export const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
export const MAX_DOWNLOAD_DESCRIPTORS = 1000;
export const MAX_SIGNED_MANIFEST_BYTES = 2 * 1024 * 1024;
const uuid = z
  .string()
  .uuid()
  .refine(
    (value) => value === value.toLowerCase(),
    "Canonical lowercase UUID required",
  );
const positive = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const nonnegative = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const artifactPinV2Schema = z
  .object({ id: uuid, revision: positive.max(2147483647) })
  .strict();
/**
 * Safety metadata the legacy feed carried for each artifact and the desktop shows before applying:
 * the artifact's display name, the files it changes in the game install, and how to undo that.
 * Required in newly projected catalogs; optional when parsing because catalog version 2 (already
 * published and signed) predates them. Bounds are tighter than the private artifact document so
 * 1000 descriptors still fit MAX_SOURCE_BYTES in all realistic cases (the projection is rejected
 * for capacity otherwise); the path rule is identical to the private artifact's relativePath.
 */
export const MAX_DESCRIPTOR_NAME = 500;
export const MAX_DESCRIPTOR_MUTATES = 100;
export const MAX_DESCRIPTOR_CONDITION = 1000;
export const MAX_DESCRIPTOR_UNDO = 4000;
export const relativeInstallPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      !/^[\\/]/.test(value) &&
      !/[:\u0000-\u001f]/.test(value) &&
      value
        .split(/[\\/]/)
        .every((part) => part !== "" && part !== "." && part !== ".."),
    "Expected a relative installation path",
  );
export const descriptorMutationSchema = z
  .object({
    path: relativeInstallPathSchema,
    condition: z.string().max(MAX_DESCRIPTOR_CONDITION).nullable(),
  })
  .strict();
const descriptorMetadata = {
  name: z.string().min(1).max(MAX_DESCRIPTOR_NAME).optional(),
  mutates: z
    .array(descriptorMutationSchema)
    .max(MAX_DESCRIPTOR_MUTATES)
    .optional(),
  undo: z.string().max(MAX_DESCRIPTOR_UNDO).nullable().optional(),
};
/** Hosted: bytes served from our own storage under a public delivery grant (historical shape). */
export const hostedDownloadDescriptorV2Schema = z
  .object({
    artifact: artifactPinV2Schema,
    deliveryId: uuid,
    sha256: sha,
    byteLength: positive.max(MAX_DOWNLOAD_BYTES),
    downloadPath: z.string(),
    ...descriptorMetadata,
  })
  .strict()
  .refine(
    (value) => value.downloadPath === `/downloads/${value.deliveryId}/content`,
    "Exact canonical download path required",
  );
export const MAX_ORIGIN_URL_LENGTH = 2048;
/**
 * Printable ASCII, https, no credentials or fragment, and already in WHATWG canonical form
 * (`value === new URL(value).href`), so what the signer reads is exactly what is fetched: no
 * backslash userinfo tricks, percent-encoded hosts or alternate numeric IP spellings. Hosts must be
 * public-looking DNS names: no IP literals, no localhost/*.localhost, no single-label names.
 */
export function isPublicHostname(hostname: string): boolean {
  if (hostname === "" || hostname.startsWith("[") || !hostname.includes("."))
    return false;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return false;
  return !/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}
export const originUrlSchema = z
  .string()
  .min(9)
  .max(MAX_ORIGIN_URL_LENGTH)
  .refine((value) => {
    if (!/^[\x21-\x7e]+$/.test(value) || value.includes("#")) return false;
    try {
      const url = new URL(value);
      return (
        url.href === value &&
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.hash &&
        isPublicHostname(url.hostname)
      );
    } catch {
      return false;
    }
  }, "Expected a canonical https origin URL on a public DNS host, without credentials or fragment");
/**
 * Origin: a deliberately link-only artifact that we never host. The desktop fetches originUrl
 * and trusts the bytes only if their SHA-256 (and byteLength when pinned) match this descriptor.
 */
export const originDownloadDescriptorV2Schema = z
  .object({
    kind: z.literal("origin"),
    artifact: artifactPinV2Schema,
    originUrl: originUrlSchema,
    sha256: sha,
    byteLength: positive.max(MAX_DOWNLOAD_BYTES).optional(),
    ...descriptorMetadata,
  })
  .strict();
export const downloadDescriptorV2Schema = z.union([
  hostedDownloadDescriptorV2Schema,
  originDownloadDescriptorV2Schema,
]);
export type HostedDownloadV2 = z.infer<typeof hostedDownloadDescriptorV2Schema>;
export type OriginDownloadV2 = z.infer<typeof originDownloadDescriptorV2Schema>;
export type DownloadV2 = HostedDownloadV2 | OriginDownloadV2;
export const isOriginDownload = (d: DownloadV2): d is OriginDownloadV2 =>
  "kind" in d && d.kind === "origin";
const step = z.discriminatedUnion("kind", [
  ...recipeSchema.shape.steps.element.options,
  ...fileStepSchemas(artifactPinV2Schema),
]);
export const publicRecipeV2Schema = z
  .object({
    ...publicRecipeSchema.shape,
    id: uuid,
    steps: z.array(step).min(1).max(100),
    downloads: z.array(downloadDescriptorV2Schema).max(100),
  })
  .strict()
  .refine(
    (recipe) => recipe.category !== "fix" || !!recipe.problem.trim(),
    "A fix requires a problem",
  )
  .refine(
    (recipe) => recipeStatus(recipe) === "verified",
    "Published recipes require verified evidence",
  )
  .superRefine((recipe, ctx) => {
    const pins: { id: string; revision: number }[] = [];
    const seen = new Set<string>();
    for (const step of recipe.steps) {
      const pin =
        "artifact" in step
          ? step.artifact
          : "prefixExecArtifact" in step
            ? step.prefixExecArtifact
            : undefined;
      if (!pin) continue;
      const key = `${pin.id}:${pin.revision}`;
      if (!seen.has(key)) {
        seen.add(key);
        pins.push(pin);
      }
    }
    if (
      pins.length !== recipe.downloads.length ||
      pins.some(
        (pin, i) =>
          pin.id !== recipe.downloads[i]?.artifact.id ||
          pin.revision !== recipe.downloads[i]?.artifact.revision,
      )
    )
      ctx.addIssue({
        code: "custom",
        path: ["downloads"],
        message:
          "Downloads must cover distinct pins exactly in first-reference order",
      });
  });
export const publicGameV2Schema = z
  .object({
    ...publicGameSchema.shape,
    id: uuid,
    recipes: z.array(publicRecipeV2Schema).max(100),
  })
  .strict();
export const catalogV2Schema = z
  .object({
    schemaVersion: z.literal(2),
    games: z.array(publicGameV2Schema).max(1000),
  })
  .strict()
  .superRefine((catalog, ctx) => {
    const games = new Set<string>(),
      recipes = new Set<string>();
    const deliveries = new Map<string, string>(),
      pins = new Map<string, string>();
    let count = 0;
    for (const game of catalog.games) {
      if (games.has(game.id))
        ctx.addIssue({ code: "custom", message: "Duplicate game" });
      games.add(game.id);
      for (const recipe of game.recipes) {
        if (recipes.has(recipe.id))
          ctx.addIssue({ code: "custom", message: "Duplicate recipe" });
        recipes.add(recipe.id);
        for (const download of recipe.downloads) {
          count++;
          const pin = `${download.artifact.id}:${download.artifact.revision}`;
          if (isOriginDownload(download)) {
            const bytes = `origin:${download.sha256}:${download.originUrl}:${download.byteLength ?? ""}`;
            if (pins.has(pin) && pins.get(pin) !== bytes)
              ctx.addIssue({
                code: "custom",
                message: "Pinned bytes conflict across catalog",
              });
            pins.set(pin, bytes);
            continue;
          }
          const identity = `${download.artifact.id}:${download.sha256}:${download.byteLength}`;
          const bytes = `${download.sha256}:${download.byteLength}`;
          if (
            deliveries.has(download.deliveryId) &&
            deliveries.get(download.deliveryId) !== identity
          )
            ctx.addIssue({
              code: "custom",
              message: "Delivery identity conflicts across catalog",
            });
          if (pins.has(pin) && pins.get(pin) !== bytes)
            ctx.addIssue({
              code: "custom",
              message: "Pinned bytes conflict across catalog",
            });
          deliveries.set(download.deliveryId, identity);
          pins.set(pin, bytes);
        }
      }
    }
    if (count > MAX_DOWNLOAD_DESCRIPTORS)
      ctx.addIssue({
        code: "custom",
        message: "Catalog download capacity exceeded",
      });
  });
export type CatalogV2 = z.infer<typeof catalogV2Schema>;
function boundedJson(json: string, max: number): unknown {
  if (
    typeof json !== "string" ||
    json.length > max ||
    new TextEncoder().encode(json).length > max
  )
    throw new Error("JSON source exceeds supported size");
  return JSON.parse(json);
}
export function parseCatalogV2(json: string): CatalogV2 {
  return catalogV2Schema.parse(boundedJson(json, MAX_SOURCE_BYTES));
}
export const manifestV2Schema = z
  .object({
    product: z.literal("loadkit-readonly-catalog"),
    schemaVersion: z.literal(2),
    minClientVersion: z.literal(2),
    version: positive,
    issuedAt: nonnegative,
    expiresAt: positive,
    snapshot: z
      .object({
        path: z
          .string()
          .regex(/^\/v2\/catalog\/snapshots\/[a-f0-9]{64}\.sqlite$/),
        sha256: sha,
        size: positive.min(512).max(MAX_SNAPSHOT_BYTES),
      })
      .strict(),
    policy: z
      .object({
        generation: nonnegative,
        revokedRecipeIds: z.array(uuid).max(MAX_REVOKED_RECIPE_IDS),
        automaticApply: z.literal(false),
      })
      .strict(),
  })
  .strict()
  .refine(
    (value) =>
      value.expiresAt > value.issuedAt &&
      value.expiresAt - value.issuedAt <= POLICY_LIFETIME_MS &&
      value.snapshot.path ===
        `/v2/catalog/snapshots/${value.snapshot.sha256}.sqlite`,
    "Invalid manifest bounds",
  );
export type ManifestV2 = z.infer<typeof manifestV2Schema>;
export const signedManifestV2Schema = z
  .object({
    keyId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    payload: manifestV2Schema,
    signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  })
  .strict();
// Structural parsing only; consumers must authenticate the canonical payload separately.
export function parseSignedManifestV2(json: string) {
  return signedManifestV2Schema.parse(
    boundedJson(json, MAX_SIGNED_MANIFEST_BYTES),
  );
}
