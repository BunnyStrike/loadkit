import { join, resolve, sep } from 'node:path';
import type { StepEntry } from '../../shared/types';
import { AUTOMATABLE_CONFIG_ROOT } from '../../shared/recipe-automation';
import type { MachineFacts, PlanResult, PlannedChange } from './types';

export interface ConfigEditPlanDeps {
  readFile: (p: string) => string | null;
  exists: (p: string) => boolean;
}

export interface ConfigEditWriteDeps {
  writeFile: (p: string, s: string) => void;
}

type ConfigEditChange = Extract<PlannedChange, { kind: 'config-edit' }>;

// v1 only knows how to resolve a config file relative to the install dir. Every other root
// (Proton compatdata prefix, Steam userdata, XDG config) needs machine facts this planner
// doesn't have — guessing a path would risk writing the wrong file, so those render as manual
// (see StepEntry.configPathRoot's comment in shared/types.ts for why install-dir alone isn't
// enough in general; this planner just declines the ones it can't safely resolve).
const SUPPORTED_ROOT = AUTOMATABLE_CONFIG_ROOT;

/** Resolve `configFile` under `installDir` and guard against it escaping that directory —
 *  mirrors installer/appimage.ts's appImagePath containment check (resolve + startsWith(base+sep)).
 *  A recipe's configFile is data from an independently-deployed catalog service, not something
 *  we can trust to stay inside the install dir on its own. */
function resolveInstallDirTarget(installDir: string, configFile: string): string | null {
  const base = resolve(installDir);
  const full = resolve(join(base, configFile));
  if (full !== base + sep + configFile && !full.startsWith(base + sep)) return null;
  return full;
}

/** A line that sets `key`, as both the writer and the presence check read it. */
const iniKeyPattern = (key: string) => new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`);

function setIniLikeKey(content: string | null, key: string, value: string): string {
  const line = `${key}=${value}`;
  if (content === null || content === '') return `${line}\n`;
  const lines = content.split('\n');
  // Trailing '' from a final newline must not become a stray blank line if we append below.
  const hadTrailingNewline = lines[lines.length - 1] === '';
  const body = hadTrailingNewline ? lines.slice(0, -1) : lines;
  const pattern = iniKeyPattern(key);
  let found = false;
  const next = body.map((l) => {
    if (pattern.test(l)) {
      found = true;
      return line;
    }
    return l;
  });
  if (!found) next.push(line);
  return next.join('\n') + '\n';
}

/** Parses `content` and returns the plain object it represents, or `undefined` if `content`
 *  does not parse to a plain object at all (invalid JSON, or valid JSON that's an array/scalar/
 *  null). Distinct from "file didn't exist" (`content === null`), which the caller handles by
 *  starting from `{}` — an EXISTING file that isn't a plain object must never be silently
 *  overwritten (see planConfigEdit's json case: this is the manual-fallback signal). */
function parseJsonObject(content: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function setJsonKeyOnObject(obj: Record<string, unknown>, key: string, value: string): string {
  const parts = key.split('.').filter(Boolean);
  if (parts.length <= 1) {
    obj[key] = value;
  } else {
    let cursor: Record<string, unknown> = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const segment = parts[i];
      const existing = cursor[segment];
      const child = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
      cursor[segment] = child;
      cursor = child as Record<string, unknown>;
    }
    cursor[parts[parts.length - 1]] = value;
  }
  return JSON.stringify(obj, null, 2);
}

/** Pure: reads via `deps.readFile`/`deps.exists` only, never writes. Computes the full `before`/
 *  `after` file contents so the caller can preview the diff before anything touches disk. */
export function planConfigEdit(
  step: StepEntry,
  stepIndex: number,
  facts: MachineFacts,
  deps: ConfigEditPlanDeps,
): PlanResult {
  const { configFile, configKey, configValue, configFormat, configPathRoot } = step;
  if (!configFile || !configKey || configValue === undefined || !configFormat) {
    return { status: 'manual', reason: 'config-edit step is missing configFile/configKey/configValue/configFormat' };
  }
  if (configPathRoot !== SUPPORTED_ROOT) {
    return {
      status: 'manual',
      reason: `configPathRoot "${configPathRoot ?? '(none)'}" is not supported in v1 (only "${SUPPORTED_ROOT}")`,
    };
  }
  const targetPath = resolveInstallDirTarget(facts.installDir, configFile);
  if (targetPath === null) {
    return { status: 'refused', reason: `configFile "${configFile}" escapes the install directory` };
  }

  const before = deps.exists(targetPath) ? deps.readFile(targetPath) : null;

  let after: string;
  switch (configFormat) {
    case 'ini':
    case 'cfg':
      after = setIniLikeKey(before, configKey, configValue);
      break;
    case 'json': {
      let obj: Record<string, unknown>;
      if (before === null) {
        // No existing file — a fresh { key: value } object is a safe thing to create.
        obj = {};
      } else {
        const parsed = parseJsonObject(before);
        if (parsed === undefined) {
          // The file exists but isn't valid JSON, or isn't a plain object (array/scalar/null).
          // Silently replacing it with { key: value } would nuke whatever the user actually has
          // there — same "prefer manual over corrupting a file" stance as the xml case and the
          // path-traversal guard. Refuse to guess; let the user edit it by hand.
          return { status: 'manual', reason: 'the existing config file is not valid JSON — edit it by hand' };
        }
        obj = parsed;
      }
      after = setJsonKeyOnObject(obj, configKey, configValue);
      break;
    }
    case 'xml':
      // XML key/value editing is open-ended (attribute vs. element, namespaces, nesting) — no
      // trivially-safe interpretation of an arbitrary configKey/configValue pair exists, and a
      // fragile rewrite risks corrupting a file we can't easily diff-verify. Render as manual.
      return { status: 'manual', reason: 'xml editing not automated in v1 — apply this change manually' };
    default:
      return { status: 'manual', reason: `unsupported configFormat "${configFormat}"` };
  }

  const change: ConfigEditChange = {
    kind: 'config-edit',
    stepIndex,
    targetPath,
    before,
    after,
    summary: `Set ${configKey}=${configValue} in ${configFile}`,
  };
  return { status: 'planned', change };
}

/** Whether `content` already holds the value this step sets, judged by MEANING, not text. The game
 *  owns its config and rewrites it in its own formatting (compact JSON, `key = value` spacing, no
 *  final newline); comparing against the engine's own rendering read every such file as "not
 *  installed" and rewrote it on every launch. Only the key this step sets is compared, using the
 *  same key/path rules the writer uses (setIniLikeKey / setJsonKeyOnObject). */
export function configEditPresent(step: StepEntry, content: string | null): boolean {
  const { configKey, configValue, configFormat } = step;
  if (content === null || !configKey || configValue === undefined) return false;
  if (configFormat === 'ini' || configFormat === 'cfg') {
    const pattern = iniKeyPattern(configKey);
    const values = content.split('\n').filter((line) => pattern.test(line))
      .map((line) => line.slice(line.indexOf('=') + 1).trim());
    // The writer rewrites EVERY matching line, so every one must already hold the value.
    return values.length > 0 && values.every((value) => value === configValue);
  }
  if (configFormat === 'json') {
    const parsed = parseJsonObject(content);
    if (!parsed) return false;
    const parts = configKey.split('.').filter(Boolean);
    const path = parts.length <= 1 ? [configKey] : parts;
    let cursor: unknown = parsed;
    for (const segment of path) {
      if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor) || !Object.hasOwn(cursor, segment)) return false;
      cursor = (cursor as Record<string, unknown>)[segment];
    }
    // The writer always stores the catalog's string value, so a string equal to it is the edit.
    return cursor === configValue;
  }
  return false;
}

export function writeConfigEdit(change: ConfigEditChange, deps: ConfigEditWriteDeps): void {
  deps.writeFile(change.targetPath, change.after);
}
