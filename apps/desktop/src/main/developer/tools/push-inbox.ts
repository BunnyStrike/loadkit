import { recipeSchema } from '@rig/catalog/domain';
import type { DeveloperPushedBuild, DeveloperPushedRecipe } from '../../../shared/types';

/** Largest file the inbox looks at. Anything bigger is listed as a problem and never read. */
export const BUILD_LIMIT = 2 * 1024 ** 3;
export const RECIPE_LIMIT = 512 * 1024;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;

export interface InboxFs {
  mkdirSync(p: string, o: { recursive: true; mode: number }): unknown;
  chmodSync(p: string, mode: number): void;
  readdirSync(p: string): string[];
  lstatSync(p: string): { isFile(): boolean; isSymbolicLink(): boolean; size: number; mtimeMs: number };
  readFileSync(p: string, enc: 'utf8'): string;
  /** First bytes of a file. */
  readHead(p: string, bytes: number): Buffer;
  rmSync(p: string, o?: { force?: boolean }): void;
}

export interface InboxDeps {
  /** `<userData>/developer/inbox`: builds/ and recipes/ go under it. */
  dir: string;
  fs: InboxFs;
  join: (...p: string[]) => string;
  /** sha256 of a whole file, streamed. */
  hashFile: (p: string) => Promise<string>;
}

/** An AppImage (type 2) is an ELF file with "AI\x02" at byte 8. */
export function isAppImageHead(head: Buffer): boolean {
  return head.length >= 11 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46
    && head[8] === 0x41 && head[9] === 0x49 && head[10] === 0x02;
}

/** Checks a pushed recipe against the catalog's own recipe schema. Nothing is installed: a pushed
 *  recipe is unsigned, and Loadkit only installs from the signed catalog. */
export function checkRecipe(text: string): Pick<DeveloperPushedRecipe, 'valid' | 'problem' | 'recipeId' | 'title' | 'steps'> {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { valid: false, problem: "Isn't valid JSON." }; }
  const r = recipeSchema.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues[0];
    return { valid: false, problem: first ? `${first.path.join('.') || 'recipe'}: ${first.message}` : "Doesn't match the recipe format." };
  }
  return { valid: true, recipeId: r.data.slug, title: r.data.title, steps: r.data.steps.length };
}

/** The push inbox: files copied over SSH (scp) into Loadkit's own data folder. It is only read
 *  while the push tool is on, and nothing in it runs or installs by itself. */
export function createPushInbox(deps: InboxDeps) {
  const buildsDir = deps.join(deps.dir, 'builds');
  const recipesDir = deps.join(deps.dir, 'recipes');
  // Hashing a 300 MB AppImage takes a moment, so keep the answer while the file is unchanged.
  const hashes = new Map<string, { size: number; mtimeMs: number; sha256: string }>();
  let builds: DeveloperPushedBuild[] = [];
  let recipes: DeveloperPushedRecipe[] = [];
  let error: string | undefined;

  const ensure = (): void => {
    for (const d of [deps.dir, buildsDir, recipesDir]) {
      deps.fs.mkdirSync(d, { recursive: true, mode: 0o700 });
      deps.fs.chmodSync(d, 0o700);
    }
  };

  const list = (d: string): string[] => {
    try { return deps.fs.readdirSync(d).filter(n => !n.startsWith('.')).sort(); } catch { return []; }
  };

  return {
    buildsDir, recipesDir,
    async scan(): Promise<void> {
      try { ensure(); error = undefined; } catch { error = "Couldn't make the inbox folder."; builds = []; recipes = []; return; }
      const nextBuilds: DeveloperPushedBuild[] = [];
      for (const name of list(buildsDir)) {
        const p = deps.join(buildsDir, name);
        let st;
        try { st = deps.fs.lstatSync(p); } catch { continue; }
        const base = { name, size: st.size, at: st.mtimeMs, sha256: '' };
        if (st.isSymbolicLink() || !st.isFile()) { nextBuilds.push({ ...base, valid: false, problem: 'Not a plain file.' }); continue; }
        if (!NAME_RE.test(name) || !name.endsWith('.AppImage')) { nextBuilds.push({ ...base, valid: false, problem: 'Name it something.AppImage, with letters, digits, dots or dashes.' }); continue; }
        if (st.size > BUILD_LIMIT) { nextBuilds.push({ ...base, valid: false, problem: 'Too big.' }); continue; }
        let head: Buffer;
        try { head = deps.fs.readHead(p, 16); } catch { nextBuilds.push({ ...base, valid: false, problem: "Couldn't read it." }); continue; }
        if (!isAppImageHead(head)) { nextBuilds.push({ ...base, valid: false, problem: "Isn't an AppImage." }); continue; }
        const cached = hashes.get(name);
        let sha256 = cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs ? cached.sha256 : '';
        if (!sha256) {
          try { sha256 = await deps.hashFile(p); hashes.set(name, { size: st.size, mtimeMs: st.mtimeMs, sha256 }); } catch { nextBuilds.push({ ...base, valid: false, problem: "Couldn't read it." }); continue; }
        }
        nextBuilds.push({ ...base, sha256, valid: true });
      }
      const nextRecipes: DeveloperPushedRecipe[] = [];
      for (const name of list(recipesDir)) {
        const p = deps.join(recipesDir, name);
        let st;
        try { st = deps.fs.lstatSync(p); } catch { continue; }
        const base = { name, size: st.size, at: st.mtimeMs };
        if (st.isSymbolicLink() || !st.isFile()) { nextRecipes.push({ ...base, valid: false, problem: 'Not a plain file.' }); continue; }
        if (!NAME_RE.test(name) || !name.endsWith('.json')) { nextRecipes.push({ ...base, valid: false, problem: 'Name it something.json.' }); continue; }
        if (st.size > RECIPE_LIMIT) { nextRecipes.push({ ...base, valid: false, problem: 'Too big.' }); continue; }
        let text: string;
        try { text = deps.fs.readFileSync(p, 'utf8'); } catch { nextRecipes.push({ ...base, valid: false, problem: "Couldn't read it." }); continue; }
        nextRecipes.push({ ...base, ...checkRecipe(text) });
      }
      for (const name of [...hashes.keys()]) if (!nextBuilds.some(b => b.name === name)) hashes.delete(name);
      builds = nextBuilds;
      recipes = nextRecipes;
    },
    /** Deletes one file the person picked from the list. Only names the last scan saw are accepted. */
    remove(kind: 'build' | 'recipe', name: string): boolean {
      const known = kind === 'build' ? builds : recipes;
      if (!NAME_RE.test(name) || !known.some(f => f.name === name)) return false;
      try { deps.fs.rmSync(deps.join(kind === 'build' ? buildsDir : recipesDir, name), { force: true }); } catch { return false; }
      hashes.delete(name);
      if (kind === 'build') builds = builds.filter(b => b.name !== name); else recipes = recipes.filter(r => r.name !== name);
      return true;
    },
    state(): { inboxPath: string; builds: DeveloperPushedBuild[]; recipes: DeveloperPushedRecipe[]; error?: string } {
      return { inboxPath: deps.dir, builds, recipes, ...(error ? { error } : {}) };
    },
    clear(): void { builds = []; recipes = []; error = undefined; hashes.clear(); },
  };
}
export type PushInbox = ReturnType<typeof createPushInbox>;
