// No host filesystem mount is exposed to the extractor. Only the validated archive enters MEMFS.
import { parentPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
const next = () => new Promise((resolve) => parentPort.once('message', resolve));
(async () => {
  const lines = [];
  const { default: SevenZip } = await import(pathToFileURL(workerData.modulePath).href);
  const z = await SevenZip({
    wasmBinary: fs.readFileSync(workerData.wasmPath),
    print: (line) => {
      if (lines.length > 40000) throw new Error('Archive listing exceeds limit');
      lines.push(line);
    },
    printErr: () => {},
    stdin: () => null,
  });
  z.FS.writeFile('/archive.7z', workerData.bytes);
  if (z.callMain(['l', '-slt', '/archive.7z']) !== 0) throw new Error('Cannot inspect archive');
  const listing = lines.slice(lines.indexOf('----------') + 1).join('\n');
  if (!lines.includes('----------')) throw new Error('Invalid archive listing');
  const entries = listing
    .trim()
    .split(/\n\s*\n/)
    // A block without a Path is listing noise (a zip listing ends with one), not a member.
    .filter((block) => /^Path = /m.test(block))
    .map((block) => {
      const fields = Object.fromEntries(
        block.split('\n').map((line) => {
          const i = line.indexOf(' = ');
          return [line.slice(0, i), line.slice(i + 3)];
        }),
      );
      return {
        path: fields.Path,
        size: Number(fields.Size),
        kind:
          fields['Symbolic Link'] || fields['Hard Link'] || /l/.test(fields.Attributes || '')
            ? 'link'
            : /^D/.test(fields.Attributes || '')
              ? 'directory'
              : 'file',
        encrypted: fields.Encrypted === '+',
      };
    });
  parentPort.postMessage({ entries });
  const command = await next();
  if (command.type !== 'extract') throw new Error('Invalid extraction request');
  lines.length = 0;
  z.FS.mkdir('/out');
  if (z.callMain(['x', '-y', '-o/out', '/archive.7z']) !== 0) throw new Error('Cannot extract archive');
  for (const path of command.paths) {
    const stat = z.FS.lstat('/out/' + path);
    if (!z.FS.isFile(stat.mode)) throw new Error('Archive member is not a regular file');
    const bytes = z.FS.readFile('/out/' + path);
    parentPort.postMessage({ path, bytes }, [bytes.buffer]);
    await next();
  }
  parentPort.postMessage({ done: true });
})().catch((error) => parentPort.postMessage({ error: error.message }));
