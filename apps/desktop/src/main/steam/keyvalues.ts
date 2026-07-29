/** Parser for Steam's TEXT KeyValues format (libraryfolders.vdf, appmanifest_*.acf).
 *  NOT the binary VDF in shortcuts.vdf — that is handled by ./vdf.ts via
 *  steam-shortcut-editor. Never throws: malformed input yields whatever parsed
 *  cleanly, so one corrupt file cannot hide an entire library. */
export type KVNode = { [key: string]: string | KVNode };

type Token = { kind: 'string'; value: string } | { kind: 'open' } | { kind: 'close' };

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (ch === '{') { tokens.push({ kind: 'open' }); i++; continue; }
    if (ch === '}') { tokens.push({ kind: 'close' }); i++; continue; }
    if (ch === '"') {
      i++;
      let value = '';
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length) { value += text[i + 1]; i += 2; continue; }
        value += text[i];
        i++;
      }
      i++; // closing quote (or EOF on a truncated file)
      tokens.push({ kind: 'string', value });
      continue;
    }
    i++; // whitespace and anything unquoted
  }
  return tokens;
}

export function parseKeyValues(text: string): KVNode {
  const tokens = tokenize(text);
  const root: KVNode = {};
  const stack: KVNode[] = [root];
  let pendingKey: string | null = null;

  for (const token of tokens) {
    const current = stack[stack.length - 1];
    if (token.kind === 'string') {
      if (pendingKey === null) { pendingKey = token.value; continue; }
      current[pendingKey] = token.value;
      pendingKey = null;
      continue;
    }
    if (token.kind === 'open') {
      const child: KVNode = {};
      if (pendingKey !== null) { current[pendingKey] = child; pendingKey = null; }
      stack.push(child);
      continue;
    }
    // close
    pendingKey = null;
    if (stack.length > 1) stack.pop();
  }
  return root;
}
