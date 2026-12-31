// Checks every recipe in a catalog file the way a release is checked before it is signed.
//
//   pnpm --filter @novalite/loadkit-desktop check-recipes <catalog.json | candidate.sqlite> [--json]
//
// It fetches the recipe's links and downloads, scans the downloads with ClamAV, and applies and reverts the
// recipe in a temporary folder. It never touches an installed game and never runs anything it downloads.
// Exit 0: every recipe passed checks 1 to 5. 1: something failed. 2: the file could not be read.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { REQUIRED_RECIPE_CHECKS, type RecipeCheckReport } from '@rig/catalog/recipe-check-report';
import { checkCatalog } from './run';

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

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: 'boolean', default: false } } });
  if (positionals.length !== 1) throw new Error('usage: check-recipes <catalog.json | candidate.sqlite> [--json]');
  const report = await checkCatalog(readFileSync(positionals[0]));
  process.stdout.write(`${values.json ? JSON.stringify(report) : renderReport(report)}\n`);
  process.exitCode = passed(report) ? 0 : 1;
}
if (process.argv[1] && import.meta.filename === process.argv[1]) main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});
