import { describe, it, expect } from 'vitest';
import { parseKeyValues } from './keyvalues';

describe('parseKeyValues', () => {
  it('parses nested blocks into a plain object', () => {
    const text = `
"libraryfolders"
{
\t"0"
\t{
\t\t"path"\t\t"/home/deck/.local/share/Steam"
\t\t"label"\t\t""
\t}
}`;
    expect(parseKeyValues(text)).toEqual({
      libraryfolders: { '0': { path: '/home/deck/.local/share/Steam', label: '' } },
    });
  });

  it('ignores // line comments', () => {
    const text = `"root"\n{\n\t// a comment\n\t"k"\t\t"v"\n}`;
    expect(parseKeyValues(text)).toEqual({ root: { k: 'v' } });
  });

  it('handles escaped quotes and backslashes inside values', () => {
    const text = `"root"\n{\n\t"path"\t\t"C:\\\\Program Files\\\\Steam"\n\t"q"\t\t"say \\"hi\\""\n}`;
    expect(parseKeyValues(text)).toEqual({
      root: { path: 'C:\\Program Files\\Steam', q: 'say "hi"' },
    });
  });

  it('returns an empty object for empty or garbage input rather than throwing', () => {
    expect(parseKeyValues('')).toEqual({});
    expect(parseKeyValues('}}}{{{')).toEqual({});
  });

  it('keeps the last value when a key repeats', () => {
    const text = `"root"\n{\n\t"k"\t\t"first"\n\t"k"\t\t"second"\n}`;
    expect(parseKeyValues(text)).toEqual({ root: { k: 'second' } });
  });
});
