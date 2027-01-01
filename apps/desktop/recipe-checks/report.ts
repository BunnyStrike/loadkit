// Turns a report into the text a person reads, and answers whether everything passed.
import { REQUIRED_RECIPE_CHECKS, type RecipeCheckReport } from '@rig/catalog/recipe-check-report';

const plain = (text: string) => text.replace(/[\p{C}]+/gu, ' ');
export const passed = (report: RecipeCheckReport) => !report.catalogProblems.length
  && report.recipes.every((r) => REQUIRED_RECIPE_CHECKS.every((name) => r.checks[name].status === 'pass'));

export function renderReport(report: RecipeCheckReport): string {
  const lines = report.catalogProblems.map((p) => `FAIL  schema: ${p}`);
  for (const recipe of report.recipes) {
    lines.push('', `${recipe.game}: ${recipe.title}`);
    REQUIRED_RECIPE_CHECKS.forEach((name, i) => {
      const check = recipe.checks[name];
      lines.push(`  ${i + 1} ${name.padEnd(13)} ${{ pass: 'pass', fail: 'FAIL', 'not-run': 'not run' }[check.status]}`);
      for (const p of check.problems) lines.push(`      problem: ${p}`);
      for (const w of check.warnings) lines.push(`      note: ${w}`);
    });
    lines.push('  6 device run    waiting (needs a Steam Machine or Deck)');
  }
  lines.push('', passed(report) ? `All ${report.recipes.length} recipes passed checks 1 to 5.` : 'Not ready to sign.');
  return lines.map(plain).join('\n');
}
