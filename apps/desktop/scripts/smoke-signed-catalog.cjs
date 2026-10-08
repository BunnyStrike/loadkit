/* eslint-disable @typescript-eslint/no-require-imports -- Native Electron CommonJS harness configures isolated userData before importing the built runtime. */
// Run with native Electron after LOADKIT_CATALOG_SMOKE_BUILD=1 electron-vite build.
// Synthetic data only; no app main, accounts, Steam paths, or external network.
const { app } = require('electron');
const fs = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { webcrypto, createHash } = require('node:crypto');
const initSqlJs = require('sql.js');
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
const directory = require('node:fs').mkdtempSync(join(tmpdir(), 'loadkit-native-catalog-'));
app.setPath('userData', join(directory, 'electron-state'));
let service;
app.whenReady().then(async () => {
  const { configuredCatalog } = await import(pathToFileURL(resolve('out/main/catalog-runtime.js')).href);
  const pair = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const key = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  const SQL = await initSqlJs(); const db = new SQL.Database();
  db.run('PRAGMA user_version=1; CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE games (id TEXT PRIMARY KEY, document TEXT NOT NULL);');
  db.run("INSERT INTO metadata VALUES('version','1'),('schemaVersion','1')");
  const game = { id: '11111111-1111-4111-8111-111111111111', name: 'Native fixture', slug: 'native-fixture', summary: '', steamAppId: '123', recipes: [] };
  db.run('INSERT INTO games VALUES(?,?)', [game.id, JSON.stringify(game)]);
  const bytes = new Uint8Array(db.export()); db.close();
  const hash = createHash('sha256').update(bytes).digest('hex');
  const now = Date.now();
  const payload = { product: 'loadkit-readonly-catalog', schemaVersion: 1, minClientVersion: 1, version: 1, issuedAt: now, expiresAt: now + 3600000, snapshot: { path: `/v1/catalog/snapshots/${hash}.sqlite`, sha256: hash, size: bytes.length }, policy: { generation: 1, revokedRecipeIds: [], automaticApply: false } };
  const signature = Buffer.from(await webcrypto.subtle.sign('Ed25519', pair.privateKey, new TextEncoder().encode(canonical(payload)))).toString('base64url');
  let requests = 0;
  globalThis.fetch = async url => {
    requests++;
    if (url === 'https://fixture.invalid/v1/catalog/manifest') return Response.json({ keyId: 'fixture', payload, signature });
    if (url === `https://fixture.invalid${payload.snapshot.path}`) return new Response(bytes);
    throw new Error('Unexpected network request refused');
  };
  const file = join(directory, 'public-config.json');
  await fs.writeFile(file, JSON.stringify({ origin: 'https://fixture.invalid', keys: { fixture: key } }));
  service = configuredCatalog(directory, file, async () => [], () => {});
  assert.deepEqual(await service.read(), []);
  assert.equal(requests, 0);
  await service.refresh();
  assert.equal(service.status().error, null);
  assert.equal((await service.read())[0].id, 'native-fixture');
  assert.deepEqual((await service.read())[0].recipes, []);
  assert.equal(service.status().policyFresh, true);
  assert.equal(requests, 2);
  service.dispose();
  globalThis.fetch = async () => { throw new Error('offline'); };
  service = configuredCatalog(directory, file, async () => [], () => {});
  assert.equal((await service.read())[0].readOnlyCatalog.source, 'signed-cache');
  await service.refresh();
  assert.equal((await service.read())[0].id, 'native-fixture');
  assert.match(service.status().error, /unavailable/);
  console.log(JSON.stringify({ ok: true, electron: process.versions.electron, node: process.versions.node, sqlite: process.versions.sqlite, snapshotBytes: bytes.length, signature: 'verified', offlineRestart: 'verified', bundledRuntime: 'verified', requests }));
}).catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
  service?.dispose();
  if (directory) await fs.rm(directory, { recursive: true, force: true });
  app.exit(process.exitCode || 0);
});
