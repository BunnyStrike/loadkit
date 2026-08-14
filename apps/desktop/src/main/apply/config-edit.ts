import { join, resolve, sep } from 'node:path';
import type { StepEntry } from '../../shared/types';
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
const SUPPORTED_ROOT = 'install-dir';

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

function setIniLikeKey(content: string | null, key: string, value: string): string {
  const line = `${key}=${value}`;
  if (content === null || content === '') return `${line}\n`;
  const lines = content.split('\n');
  // Trailing '' from a final newline must not become a stray blank line if we append below.
  const hadTrailingNewline = lines[lines.length - 1] === '';
  const body = hadTrailingNewline ? lines.slice(0, -1) : lines;
  const pattern = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`);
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

function setJsonKey(content: string | null, key: string, value: string): string {
  let obj: Record<string, unknown> = {};
  if (content !== null) {
    try {
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = {};
    }
  }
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
    case 'json':
      after = setJsonKey(before, configKey, configValue);
      break;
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

export function writeConfigEdit(change: ConfigEditChange, deps: ConfigEditWriteDeps): void {
  deps.writeFile(change.targetPath, change.after);
}
