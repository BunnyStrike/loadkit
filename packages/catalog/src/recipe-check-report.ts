import { z } from "zod";
import type { CatalogV2 } from "./catalog-format-v2";

/**
 * The result of the automated recipe checks, and the one rule for reading it: which recipes may be
 * signed. The checker (apps/desktop/recipe-checks) writes it and the release signer reads it, so the
 * shape and the rule live here once. A report is evidence for one exact catalog file (`inputSha256`).
 */
export const REQUIRED_RECIPE_CHECKS = ["schema", "lint", "permissions", "files", "apply-revert"] as const;
export type RequiredRecipeCheck = (typeof REQUIRED_RECIPE_CHECKS)[number];
const text = z.string().min(1).max(2000);
const result = z
  .object({
    /** `not-run` means an earlier check failed first. It never counts as a pass. */
    status: z.enum(["pass", "fail", "not-run"]),
    problems: z.array(text).max(200),
    warnings: z.array(text).max(200),
  })
  .strict()
  .refine((r) => (r.status === "fail") === r.problems.length > 0, "Problems and status disagree");
export type RecipeCheckResult = z.infer<typeof result>;
export const recipeCheckReportSchema = z
  .object({
    reportVersion: z.literal(1),
    inputSha256: z.string().regex(/^[a-f0-9]{64}$/),
    checkedAt: z.iso.datetime(),
    /** Problems with the file as a whole. When it does not parse there are no recipes to list. */
    catalogProblems: z.array(text).max(200),
    recipes: z
      .array(
        z
          .object({
            id: z.uuid(),
            game: text,
            title: text,
            checks: z
              .object({
                schema: result,
                lint: result,
                permissions: result,
                files: result,
                "apply-revert": result,
              })
              .strict(),
            /** Check 6, a run on a Steam Machine or Deck. This tool cannot do it, so it only ever waits. */
            deviceRun: z.literal("waiting"),
          })
          .strict(),
      )
      .max(100_000),
  })
  .strict();
export type RecipeCheckReport = z.infer<typeof recipeCheckReportSchema>;

/**
 * Why this catalog may not be signed on the strength of this report; empty means it may. The report is
 * re-parsed, must be about exactly these bytes, and must list every recipe once with all five checks passed.
 */
export function signingProblems(
  input: unknown,
  catalog: CatalogV2,
  catalogFileSha256: string,
): string[] {
  const parsed = recipeCheckReportSchema.safeParse(input);
  if (!parsed.success) return ["The recipe checks have not been run on this catalog"];
  const report = parsed.data;
  if (report.inputSha256 !== catalogFileSha256)
    return ["The recipe checks were run on a different catalog file"];
  const problems = [...report.catalogProblems];
  const checked = new Map(report.recipes.map((r) => [r.id, r]));
  const recipes = catalog.games.flatMap((g) => g.recipes);
  if (checked.size !== report.recipes.length || checked.size !== recipes.length)
    problems.push("The recipe checks do not cover exactly the recipes in this catalog");
  for (const recipe of recipes) {
    const entry = checked.get(recipe.id);
    if (!entry) {
      problems.push(`${recipe.slug}: not checked`);
      continue;
    }
    for (const name of REQUIRED_RECIPE_CHECKS) {
      const check = entry.checks[name];
      if (check.status === "fail")
        problems.push(...check.problems.map((p) => `${recipe.slug}: ${name}: ${p}`));
      else if (check.status !== "pass") problems.push(`${recipe.slug}: ${name}: not run`);
    }
  }
  return problems;
}
