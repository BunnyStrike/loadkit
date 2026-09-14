/**
 * The smallest Markdown a guide actually needs, as a block list a React component renders.
 *
 * NOT a Markdown library, and deliberately not one. A guide is prose the operator writes:
 * headings, paragraphs, bullets, numbered steps, and the occasional link or path in backticks.
 * Pulling a parser into an Electron bundle to serve that would be several hundred KB and a new
 * dependency to keep patched, for syntax nobody is going to write.
 *
 * Everything unrecognised DEGRADES TO A PARAGRAPH rather than being dropped. A guide is
 * instructions someone follows on a couch with the game in front of them; silently swallowing a
 * line because it used syntax this does not know is the one failure that is worse than ugly.
 */
export type MdBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'code'; text: string };

const HEADING = /^(#{1,3})\s+(.*)$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const FENCE = /^\s*```/;

export function parseMarkdown(src: string): MdBlock[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushPara = () => {
    if (para.length) blocks.push({ kind: 'paragraph', text: para.join(' ').trim() });
    para = [];
  };
  const flushList = () => {
    if (list && list.items.length) blocks.push({ kind: 'list', ...list });
    list = null;
  };
  const flushAll = () => { flushPara(); flushList(); };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (FENCE.test(line)) {
      flushAll();
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE.test(lines[i])) { body.push(lines[i]); i += 1; }
      // An UNCLOSED fence still emits what it captured. Dropping the rest of a guide because the
      // author forgot a closing fence would hide the steps, which is the whole document.
      blocks.push({ kind: 'code', text: body.join('\n') });
      continue;
    }

    if (line.trim() === '') { flushAll(); continue; }

    const h = HEADING.exec(line);
    if (h) {
      flushAll();
      blocks.push({ kind: 'heading', level: h[1].length as 1 | 2 | 3, text: h[2].trim() });
      continue;
    }

    const b = BULLET.exec(line);
    const n = !b ? NUMBERED.exec(line) : null;
    if (b || n) {
      flushPara();
      const ordered = !!n;
      // A list that switches marker mid-run starts a new list rather than silently renumbering.
      if (!list || list.ordered !== ordered) { flushList(); list = { ordered, items: [] }; }
      list.items.push((b ? b[1] : n![1]).trim());
      continue;
    }

    flushList();
    para.push(line.trim());
  }
  flushAll();
  return blocks;
}

/** Inline spans within one block's text. Same rule as the block parser: anything unrecognised
 *  stays as literal text rather than vanishing. */
export type MdSpan =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'link'; text: string; href: string };

// Ordered by precedence: code first, so backticks win over anything inside them.
const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)\s]+\))/g;

export function parseInline(src: string): MdSpan[] {
  const out: MdSpan[] = [];
  let last = 0;
  for (const m of src.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ kind: 'text', text: src.slice(last, at) });
    const tok = m[0];
    if (tok.startsWith('`')) out.push({ kind: 'code', text: tok.slice(1, -1) });
    else if (tok.startsWith('**')) out.push({ kind: 'strong', text: tok.slice(2, -2) });
    else {
      const split = tok.indexOf('](');
      out.push({ kind: 'link', text: tok.slice(1, split), href: tok.slice(split + 2, -1) });
    }
    last = at + tok.length;
  }
  if (last < src.length) out.push({ kind: 'text', text: src.slice(last) });
  return out.length ? out : [{ kind: 'text', text: src }];
}
