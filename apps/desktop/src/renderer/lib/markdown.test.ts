import { describe, it, expect } from 'vitest';
import { parseMarkdown, parseInline } from './markdown';

describe('parseMarkdown', () => {
  it('reads headings at three levels', () => {
    expect(parseMarkdown('# One\n## Two\n### Three')).toEqual([
      { kind: 'heading', level: 1, text: 'One' },
      { kind: 'heading', level: 2, text: 'Two' },
      { kind: 'heading', level: 3, text: 'Three' },
    ]);
  });

  it('joins wrapped lines into one paragraph and splits on a blank line', () => {
    expect(parseMarkdown('one\ntwo\n\nthree')).toEqual([
      { kind: 'paragraph', text: 'one two' },
      { kind: 'paragraph', text: 'three' },
    ]);
  });

  it('reads bullet and numbered lists, including the ")" form', () => {
    expect(parseMarkdown('- a\n* b')).toEqual([{ kind: 'list', ordered: false, items: ['a', 'b'] }]);
    expect(parseMarkdown('1. a\n2) b')).toEqual([{ kind: 'list', ordered: true, items: ['a', 'b'] }]);
  });

  it('starts a new list when the marker style changes, rather than renumbering silently', () => {
    expect(parseMarkdown('- a\n1. b')).toEqual([
      { kind: 'list', ordered: false, items: ['a'] },
      { kind: 'list', ordered: true, items: ['b'] },
    ]);
  });

  it('reads a fenced code block verbatim', () => {
    expect(parseMarkdown('```\nsudo steamos-readonly disable\n```')).toEqual([
      { kind: 'code', text: 'sudo steamos-readonly disable' },
    ]);
  });

  // A guide is instructions someone follows with the game in front of them. Dropping the rest of
  // the document because the author forgot a closing fence hides the steps, which IS the guide.
  it('still emits an unclosed fence rather than swallowing the rest of the guide', () => {
    expect(parseMarkdown('# T\n```\nstep one\nstep two')).toEqual([
      { kind: 'heading', level: 1, text: 'T' },
      { kind: 'code', text: 'step one\nstep two' },
    ]);
  });

  // The rule that matters most: unknown syntax degrades to text, never to nothing.
  it('degrades unrecognised syntax to a paragraph instead of dropping it', () => {
    expect(parseMarkdown('> a quote\n\n| a | table |')).toEqual([
      { kind: 'paragraph', text: '> a quote' },
      { kind: 'paragraph', text: '| a | table |' },
    ]);
  });

  it('returns nothing for an empty or whitespace-only body', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown('\n  \n')).toEqual([]);
  });

  it('closes an open list or paragraph at the end of the document', () => {
    expect(parseMarkdown('para\n- a')).toEqual([
      { kind: 'paragraph', text: 'para' },
      { kind: 'list', ordered: false, items: ['a'] },
    ]);
  });
});

describe('parseInline', () => {
  it('reads code, bold and links', () => {
    expect(parseInline('run `cmd` and **stop**')).toEqual([
      { kind: 'text', text: 'run ' },
      { kind: 'code', text: 'cmd' },
      { kind: 'text', text: ' and ' },
      { kind: 'strong', text: 'stop' },
    ]);
    expect(parseInline('[docs](https://x.dev)')).toEqual([
      { kind: 'link', text: 'docs', href: 'https://x.dev' },
    ]);
  });

  // Backticks win, so a path or a command containing asterisks is not mangled into bold.
  it('lets code win over bold inside it', () => {
    expect(parseInline('`a **b** c`')).toEqual([{ kind: 'code', text: 'a **b** c' }]);
  });

  it('returns plain text unchanged, and never returns an empty span list', () => {
    expect(parseInline('nothing special')).toEqual([{ kind: 'text', text: 'nothing special' }]);
    expect(parseInline('')).toEqual([{ kind: 'text', text: '' }]);
  });
});
