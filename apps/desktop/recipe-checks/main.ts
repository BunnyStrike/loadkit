// Checks every recipe in a catalog file the way a release is checked before it is signed.
//
//   pnpm --filter @novalite/loadkit-desktop check-recipes <catalog.json | candidate.sqlite> [--json]
//
// It fetches the recipe's links and downloads, scans the downloads with ClamAV, and applies and reverts the
// recipe in a temporary folder. It never touches an installed game and never runs anything it downloads.
// Exit 0: every recipe passed checks 1 to 5. 1: something failed. 2: the file could not be read.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { passed, renderReport } from './report';
import { checkCatalog } from './run';

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: 'boolean', default: false } } });
  if (positionals.length !== 1) throw new Error('usage: check-recipes <catalog.json | candidate.sqlite> [--json]');
  const report = await checkCatalog(readFileSync(positionals[0]));
  process.stdout.write(`${values.json ? JSON.stringify(report) : renderReport(report)}\n`);
  process.exitCode = passed(report) ? 0 : 1;
}
// Always runs, however this file was started: one that did nothing would exit 0, which means "passed".
main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});
