import { z } from "zod";
import { gameSchema, recipeSchema, recipeStatus } from "./domain";
const {
  title,
  slug: recipeSlug,
  category,
  riskClass,
  problem,
  intro,
  prerequisites,
  caveats,
  steps,
  appliesTo,
  provenance,
  verifiedOn,
  qualification,
} = recipeSchema.shape;
const recipeFields = {
  title,
  slug: recipeSlug,
  category,
  riskClass,
  problem,
  intro,
  prerequisites,
  caveats,
  steps,
  appliesTo,
  provenance,
  verifiedOn,
  qualification,
};
export const publicRecipeSchema = z
  .object({ ...recipeFields, id: z.uuid(), automaticApply: z.literal(false) })
  .strict()
  .refine(
    (recipe) => recipe.category !== "fix" || !!recipe.problem.trim(),
    "A fix requires a problem",
  )
  .refine(
    (recipe) => recipeStatus({ ...recipe, operatorNotes: "" }) === "verified",
    "Published recipes require verified evidence",
  );
const { name, slug, summary, steamAppId, epicId, gogId, battleNetId } =
  gameSchema.shape;
export const publicGameSchema = z
  .object({
    id: z.uuid(),
    name,
    slug,
    summary,
    steamAppId,
    epicId,
    gogId,
    battleNetId,
    recipes: z.array(publicRecipeSchema).max(100),
  })
  .strict();
export const catalogSchema = z
  .object({
    schemaVersion: z.literal(1),
    games: z.array(publicGameSchema).max(1000),
  })
  .strict()
  .superRefine((data, ctx) => {
    const games = new Set<string>(),
      recipes = new Set<string>();
    for (const game of data.games) {
      if (games.has(game.id))
        ctx.addIssue({ code: "custom", message: "Duplicate game" });
      games.add(game.id);
      for (const recipe of game.recipes) {
        if (recipes.has(recipe.id))
          ctx.addIssue({ code: "custom", message: "Duplicate recipe" });
        recipes.add(recipe.id);
      }
    }
  });
export type Catalog = z.infer<typeof catalogSchema>;
export const MAX_SOURCE_BYTES = 1500000;
// 20,000 UUIDs keep every valid signed envelope below the client's 2 MiB cap.
export const MAX_REVOKED_RECIPE_IDS = 20_000;
export function parseCatalog(json: string): Catalog {
  if (
    typeof json !== "string" ||
    json.length > MAX_SOURCE_BYTES ||
    new TextEncoder().encode(json).length > MAX_SOURCE_BYTES
  )
    throw new Error("Catalog source exceeds supported size");
  return catalogSchema.parse(JSON.parse(json));
}
export const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;
export const POLICY_LIFETIME_MS = 24 * 60 * 60 * 1000;
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const manifestSchema = z
  .object({
    product: z.literal("loadkit-readonly-catalog"),
    schemaVersion: z.literal(1),
    minClientVersion: z.literal(1),
    version: z.number().int().positive(),
    issuedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().positive(),
    snapshot: z
      .object({
        path: z
          .string()
          .regex(/^\/v1\/catalog\/snapshots\/[a-f0-9]{64}\.sqlite$/),
        sha256: sha,
        size: z.number().int().min(512).max(MAX_SNAPSHOT_BYTES),
      })
      .strict(),
    policy: z
      .object({
        generation: z.number().int().nonnegative(),
        revokedRecipeIds: z.array(z.uuid()).max(MAX_REVOKED_RECIPE_IDS),
        automaticApply: z.literal(false),
      })
      .strict(),
  })
  .strict()
  .refine(
    (v) =>
      v.expiresAt > v.issuedAt &&
      v.expiresAt - v.issuedAt <= POLICY_LIFETIME_MS &&
      v.snapshot.path.endsWith(`${v.snapshot.sha256}.sqlite`),
    "Invalid manifest bounds",
  );
export type Manifest = z.infer<typeof manifestSchema>;
export const signedManifestSchema = z
  .object({
    keyId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    payload: manifestSchema,
    signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  })
  .strict();
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
    .join(",")}}`;
}
export function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
export function fromBase64url(value: string) {
  return Uint8Array.from(
    atob(value.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0),
  );
}
export async function digest(bytes: Uint8Array) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", bytes as BufferSource),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
