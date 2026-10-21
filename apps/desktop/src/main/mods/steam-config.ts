/** Strict, bounded text VDF for launch decisions. Display scanning remains permissive. */
export type SteamConfig = { [key: string]: string | SteamConfig };
export function strictSteamConfig(text: string): SteamConfig {
  if (text.length > 2 * 1024 * 1024) throw new Error('Steam configuration size limit');
  let offset = 0,
    tokens = 0;
  const skip = () => {
    while (offset < text.length) {
      if (/\s/.test(text[offset])) {
        offset++;
        continue;
      }
      if (text.slice(offset, offset + 2) === '//') {
        while (offset < text.length && text[offset] !== '\n') offset++;
        continue;
      }
      break;
    }
  };
  const quoted = () => {
    skip();
    if (++tokens > 50000 || text[offset++] !== '"') throw new Error('Invalid Steam configuration');
    let value = '';
    while (offset < text.length) {
      const c = text[offset++];
      if (c === '"') return value;
      if (c === '\\') {
        const next = text[offset++];
        if (next !== '\\' && next !== '"') throw new Error('Unsupported Steam configuration escape');
        value += next;
      } else value += c;
    }
    throw new Error('Incomplete Steam configuration');
  };
  const object = (depth: number): SteamConfig => {
    if (depth > 32) throw new Error('Steam configuration depth limit');
    const result: SteamConfig = Object.create(null);
    while (true) {
      skip();
      if (offset === text.length) {
        if (depth) throw new Error('Incomplete Steam configuration');
        return result;
      }
      if (text[offset] === '}') {
        if (!depth) throw new Error('Unexpected Steam configuration end');
        offset++;
        return result;
      }
      const key = quoted().toLowerCase();
      if (['__proto__', 'constructor', 'prototype'].includes(key) || Object.hasOwn(result, key))
        throw new Error('Ambiguous Steam configuration');
      skip();
      if (text[offset] === '{') {
        offset++;
        result[key] = object(depth + 1);
      } else result[key] = quoted();
    }
  };
  return object(0);
}
export function configNode(value: string | SteamConfig | undefined): SteamConfig {
  if (!value || typeof value === 'string') throw new Error('Steam configuration section is unavailable');
  return value;
}
export function selectedProton(text: string): string {
  let node = strictSteamConfig(text);
  for (const key of ['installconfigstore', 'software', 'valve', 'steam', 'compattoolmapping'])
    node = configNode(node[key]);
  const app = node['70'];
  if (
    !app ||
    typeof app === 'string' ||
    typeof app.name !== 'string' ||
    !/^[a-zA-Z0-9_.-]{1,160}$/.test(app.name)
  )
    throw new Error('Choose an explicit Half-Life compatibility tool in Steam.');
  return app.name;
}
