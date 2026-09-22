import { describe, expect, it, vi } from 'vitest';
import { readRecipeIndex, rememberRecipe, type RecipeIndexDeps } from './recipe-index';

function memory(initial?: string): RecipeIndexDeps & { data: string | undefined } {
  const store = { data: initial } as { data: string | undefined };
  return Object.assign(store, {
    readFile: () => { if (store.data === undefined) throw new Error('ENOENT'); return store.data; },
    writeFile: (_p: string, d: string) => { store.data = d; },
  });
}

describe('recipe index', () => {
  it('reads nothing from a missing or corrupt file', () => {
    expect(readRecipeIndex('/x', memory())).toEqual({});
    expect(readRecipeIndex('/x', memory('not json'))).toEqual({});
    expect(readRecipeIndex('/x', memory('["a"]'))).toEqual({});
  });

  it('drops non-string entries', () => {
    expect(readRecipeIndex('/x', memory('{"a":"r1","b":2,"c":""}'))).toEqual({ a: 'r1' });
  });

  it('remembers a recipe and keeps the others', () => {
    const m = memory('{"hades-ii":"hades-2"}');
    rememberRecipe('/x', 'elden-ring', 'elden-ring-v2', m);
    expect(readRecipeIndex('/x', m)).toEqual({ 'hades-ii': 'hades-2', 'elden-ring': 'elden-ring-v2' });
  });

  it('skips the write when nothing changed, and never throws on a failed write', () => {
    const m = memory('{"a":"r1"}');
    const write = vi.spyOn(m, 'writeFile');
    rememberRecipe('/x', 'a', 'r1', m);
    expect(write).not.toHaveBeenCalled();
    m.writeFile = () => { throw new Error('EACCES'); };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => rememberRecipe('/x', 'b', 'r2', m)).not.toThrow();
    warn.mockRestore();
  });
});
