import { z } from "zod";

const line = z.string().trim().min(1).max(2000);
const prose = z.string().max(20000).default("");
const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(160);
const https = z
  .url()
  .max(2048)
  .refine((value) => value.startsWith("https://"), "HTTPS required");
const day = z.iso.date();
const path = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !/[\\:\x00]/.test(value) &&
      value
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== ".."),
    "Relative path required",
  );
const storeId = z.string().trim().min(1).max(200).optional();
export const gameSchema = z
  .object({
    name: line,
    slug,
    summary: prose,
    steamAppId: storeId,
    epicId: storeId,
    gogId: storeId,
    battleNetId: storeId,
    operatorNotes: prose,
    abandonment: z
      .object({
        supportStatus: z.enum(["supported", "sunset", "abandoned"]),
        assessedOn: day.optional(),
        evidence: z
          .array(
            z
              .object({ url: https, shows: line, checkedOn: day.optional() })
              .strict(),
          )
          .max(100),
      })
      .strict()
      .default({ supportStatus: "supported", evidence: [] }),
  })
  .strict();

export const qualificationSchema = z
  .object({
    version: z.literal(1),
    profiles: z
      .array(
        z
          .object({
            store: z.enum(["steam", "epic", "gog", "battlenet"]),
            appId: z.string().min(1).max(200),
            os: z.enum(["windows", "macos", "linux"]),
            arch: z.enum(["x64", "arm64"]),
            launcher: z.enum(["steam", "heroic", "battlenet", "loadkit"]),
            runner: z.enum(["native", "wine", "proton", "independent"]),
            runnerVersion: z.string().min(1).max(200).optional(),
            executable: path,
            sha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
            checkedOn: day,
            evidence: https,
            observed: line,
          })
          .strict()
          .refine(
            (profile) =>
              !["wine", "proton"].includes(profile.runner) ||
              !!profile.runnerVersion,
            "Wine/Proton profiles require an exact runnerVersion",
          ),
      )
      .min(1)
      .max(100),
  })
  .strict();
const note = { note: z.string().max(2000).optional() };
const target = z.enum([
  "steam-launch-options",
  "heroic-env",
  "heroic-wine-version",
  "prefix-env",
]);
// Artifact-bearing kinds are deliberately unsupported until the rights/policy service exists.
// Strict variants reject those records; they never drop file references and publish the rest.
const step = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("launch-option"),
      target,
      launchOption: line,
      ...note,
    })
    .strict(),
  z
    .object({
      kind: z.literal("proton-setting"),
      target,
      protonSetting: line,
      ...note,
    })
    .strict(),
  z
    .object({
      kind: z.literal("config-edit"),
      configPathRoot: z.enum([
        "install-dir",
        "prefix-userprofile",
        "steam-userdata",
        "xdg-config",
      ]),
      configFile: path,
      configKey: line,
      configValue: z.string().max(2000),
      configFormat: z.enum(["ini", "json", "cfg", "xml"]),
      ...note,
    })
    .strict(),
  z
    .object({
      kind: z.literal("game-setting"),
      settingMenuPath: line,
      settingOption: line,
      settingValue: line,
      ...note,
    })
    .strict(),
  z
    .object({
      kind: z.literal("deck-performance-setting"),
      deckSetting: line,
      deckValue: line,
      ...note,
    })
    .strict(),
  z.object({ kind: z.literal("manual"), manualText: line, ...note }).strict(),
  z
    .object({
      kind: z.literal("prefix-dependency"),
      depProvider: z.enum(["winetricks", "protontricks"]),
      depComponents: z
        .array(z.object({ value: line }).strict())
        .min(1)
        .max(100),
      depNote: z.string().max(2000).optional(),
      ...note,
    })
    .strict(),
  z
    .object({
      kind: z.literal("firmware-setting"),
      firmwareSetting: line,
      firmwareValue: line,
      firmwareWarning: line,
      ...note,
    })
    .strict(),
]);
export const recipeSchema = z
  .object({
    title: line,
    slug,
    category: z.enum(["fix", "patch", "mod"]),
    riskClass: z.enum(["standard", "drm-adjacent"]),
    problem: z.string().max(2000).default(""),
    intro: prose,
    prerequisites: prose,
    caveats: prose,
    operatorNotes: prose,
    steps: z.array(step).min(1).max(100),
    appliesTo: z.array(z.string().min(1).max(160)).max(100),
    provenance: z
      .array(
        z
          .object({
            url: https,
            title: z.string().max(2000).optional(),
            supports: line,
          })
          .strict(),
      )
      .max(100),
    verifiedOn: z
      .array(
        z
          .object({
            deviceClass: z.string().min(1).max(160),
            date: day,
            versions: z.string().max(2000).optional(),
            observed: line,
          })
          .strict(),
      )
      .max(100),
    qualification: qualificationSchema.nullable().default(null),
  })
  .strict()
  .refine((recipe) => recipe.category !== "fix" || !!recipe.problem.trim(), {
    path: ["problem"],
    message: "A fix requires the observed problem",
  });
export type Game = z.infer<typeof gameSchema>;
export type Recipe = z.infer<typeof recipeSchema>;
export function recipeStatus<
  T extends Pick<Recipe, "provenance" | "verifiedOn" | "appliesTo">,
>(recipe: T) {
  if (!recipe.provenance.length) return "draft";
  const observed = new Set(recipe.verifiedOn.map((row) => row.deviceClass));
  return recipe.appliesTo.length &&
    recipe.appliesTo.every((device) => observed.has(device))
    ? "verified"
    : "researched";
}
export function publicationError(
  game: Game,
  recipe: Pick<Recipe, "provenance" | "verifiedOn" | "appliesTo" | "riskClass">,
): string | null {
  if (recipeStatus(recipe) !== "verified")
    return "Recipe must be verified on every claimed device";
  if (
    recipe.riskClass === "drm-adjacent" &&
    (game.abandonment.supportStatus !== "abandoned" ||
      !game.abandonment.evidence.length)
  ) {
    return "DRM-adjacent recipes require evidence-backed abandonment";
  }
  return null;
}
// Versioned intermediate projection, NOT yet the desktop's signed catalog format.
// Explicit field selection prevents private revision/audit/operator metadata leaking.
export function publicGame(
  id: string,
  game: Game,
  recipes: { id: string; document: Recipe }[],
) {
  return {
    id,
    name: game.name,
    slug: game.slug,
    summary: game.summary,
    steamAppId: game.steamAppId,
    epicId: game.epicId,
    gogId: game.gogId,
    battleNetId: game.battleNetId,
    recipes: recipes.map(({ id, document: r }) => ({
      id,
      title: r.title,
      slug: r.slug,
      category: r.category,
      riskClass: r.riskClass,
      problem: r.problem,
      intro: r.intro,
      prerequisites: r.prerequisites,
      caveats: r.caveats,
      steps: r.steps,
      appliesTo: r.appliesTo,
      provenance: r.provenance,
      verifiedOn: r.verifiedOn,
      qualification: r.qualification,
      automaticApply: false,
    })),
  };
}
