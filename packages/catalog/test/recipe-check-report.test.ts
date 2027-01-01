import { describe, expect, it } from "vitest";
import type { CatalogV2 } from "../src/catalog-format-v2";
import { REQUIRED_RECIPE_CHECKS, signingProblems, type RecipeCheckReport } from "../src/recipe-check-report";

const SHA = "a".repeat(64);
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const catalog = { schemaVersion: 2, games: [{ recipes: [{ id: id(1), slug: "one" }, { id: id(2), slug: "two" }] }] } as unknown as CatalogV2;
const pass = { status: "pass" as const, problems: [], warnings: [] };
const entry = (n: number) => ({ id: id(n), game: "Game", title: "Recipe", deviceRun: "waiting" as const,
  checks: { schema: pass, lint: pass, permissions: pass, files: pass, "apply-revert": pass } });
const report = (recipes = [entry(1), entry(2)]): RecipeCheckReport => ({ reportVersion: 1, inputSha256: SHA, checkedAt: "2026-12-31T00:00:00.000Z", catalogProblems: [], recipes });

describe("signingProblems", () => {
  it("allows a catalog whose every recipe passed", () => expect(signingProblems(report(), catalog, SHA)).toEqual([]));
  it.each([undefined, null, {}, { ...report(), reportVersion: 2 }, { ...report(), extra: 1 }])("refuses a missing or malformed report %#", (input) =>
    expect(signingProblems(input, catalog, SHA)).toEqual(["The recipe checks have not been run on this catalog"]));
  it("refuses a report about other bytes", () => expect(signingProblems(report(), catalog, "b".repeat(64))).toHaveLength(1));
  it("refuses a recipe that is missing, listed twice or extra", () => {
    for (const recipes of [[entry(1)], [entry(1), entry(1)], [entry(1), entry(2), entry(3)]])
      expect(signingProblems(report(recipes), catalog, SHA)).not.toEqual([]);
  });
  it.each(REQUIRED_RECIPE_CHECKS)("refuses when %s failed or did not run", (name) => {
    for (const result of [{ status: "fail" as const, problems: ["broken"], warnings: [] }, { status: "not-run" as const, problems: [], warnings: [] }]) {
      const bad = entry(2); bad.checks = { ...bad.checks, [name]: result };
      expect(signingProblems(report([entry(1), bad]), catalog, SHA)).toEqual([expect.stringMatching(/^two: /)]);
    }
  });
  it("refuses a fail that hides its reason and a problem with the whole catalog", () => {
    const bad = entry(2); bad.checks = { ...bad.checks, lint: { status: "fail" as never, problems: [], warnings: [] } };
    expect(signingProblems(report([entry(1), bad]), catalog, SHA)).toHaveLength(1);
    expect(signingProblems({ ...report(), catalogProblems: ["bad file"] }, catalog, SHA)).toEqual(["bad file"]);
  });
});
