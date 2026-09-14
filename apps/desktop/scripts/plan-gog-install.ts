import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { preflightGogInstall } from '../src/main/gog/preflight';

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
function readJson(path: string): unknown {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_INPUT_BYTES) throw new Error('Invalid input file');
    const bytes = readFileSync(fd);
    if (bytes.length > MAX_INPUT_BYTES) throw new Error('Invalid input file');
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } finally { closeSync(fd); }
}

const args = process.argv.slice(2);
if (args.length !== 4 || args[0] !== '--request' || args[2] !== '--info') {
  process.stdout.write(`${JSON.stringify({ error: 'Usage: plan-gog-install.ts --request <json-file> --info <json-file>' })}\n`);
  process.exitCode = 1;
} else {
  try {
    const plan = preflightGogInstall(readJson(args[1]), readJson(args[3]));
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    process.exitCode = plan.status === 'ready' || plan.status === 'setup-required' ? 0 : 2;
  } catch {
    // Parser and filesystem exception messages can contain arbitrary input or account paths.
    process.stdout.write(`${JSON.stringify({ error: 'Could not read valid preflight JSON files.' })}\n`);
    process.exitCode = 1;
  }
}
