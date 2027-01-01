// Check 3: what the recipe does to a computer is what it says it does.
//
// The format has no separate list of permissions yet (that comes with LOAD-167), so "declared" means what the
// signed recipe already states: its step kinds (a fixed list, enforced by the schema), where each step writes
// (enforced by comparing the test folder before and after, in sandbox.ts), and each download's name, changed
// files and undo text. This file checks the last part against the files the recipe really placed.
import { posix } from 'node:path';
import type { Placed } from './sandbox';
import type { CatalogRecipe, Findings } from './lint';

/** Files that run as, or are loaded into, a program, or that change Windows when opened. Windows ignores dots
 *  and spaces at the end of a name. */
const PROGRAM = /\.(?:exe|dll|sys|ocx|cpl|drv|lnk|reg|inf|hta|js|jse|vbe|wsf|pif|asi|com|scr|msi|bat|cmd|ps1|vbs|jar|so(?:\.\d+)*|dylib|sh|run|appimage|x86|x86_64)[. ]*$/i;

/** Whether `text` has this file name on its own, not as the end of a longer one. */
const mentions = (text: string, name: string) => text.split(name).slice(0, -1).some((before) => !/[\w-]$/.test(before));

export function checkPermissions(recipe: CatalogRecipe, placed: Placed[]): Findings {
  const problems: string[] = [];
  const byPin = new Map(recipe.downloads.map((d) => [`${d.artifact.id}:${d.artifact.revision}`, d]));
  for (const d of recipe.downloads) if (d.mutates === undefined) problems.push(`${d.name ?? d.artifact.id} does not say which game files it changes`);
  const executables = new Set((recipe.qualification?.profiles ?? []).map((p) => p.executable.toLowerCase()));

  recipe.steps.forEach((step, i) => {
    if (step.kind === 'prefix-exec') {
      const d = byPin.get(`${step.prefixExecArtifact.id}:${step.prefixExecArtifact.revision}`);
      if (!d?.undo?.trim()) problems.push(`step ${i + 1} runs a program but does not say how to undo it`);
      return;
    }
    if (step.kind !== 'artifact' && step.kind !== 'archive') return;
    const d = byPin.get(`${step.artifact.id}:${step.artifact.revision}`);
    const changes = (d?.mutates ?? []).map((m) => m.path.replace(/\\/g, '/').toLowerCase());
    // An archive says only which folder it opens into, so any program inside has to be named to the user.
    const named = [step.note, d?.undo, ...changes].join('\n').toLowerCase();
    for (const file of placed.filter((p) => p.step === i + 1 && p.path.startsWith('game/'))) {
      const path = file.path.slice('game/'.length).replace(/\\/g, '/'), lower = path.toLowerCase();
      if (executables.has(lower) && !changes.includes(lower)) problems.push(`step ${i + 1} replaces the game's program ${path} without listing it as changed`);
      else if (step.kind === 'archive' && PROGRAM.test(path) && !mentions(named, posix.basename(lower))) problems.push(`step ${i + 1} adds the program ${path} without naming it in the step note, changed files or undo text`);
    }
  });
  return { problems, warnings: [] };
}
