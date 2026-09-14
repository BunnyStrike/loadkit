// Public read-only contract probe. No account/session data or credentials.
// Run from the repository root: node --import tsx apps/loadkit-desktop/scripts/probe-game-metadata.ts
import assert from 'node:assert/strict';
import { parseGogMetadata, parseSteamMetadata, parseEpicArtwork } from '../src/main/game-metadata/index';
async function json(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  assert.equal(response.status, 200);
  return response.json();
}
async function main() {
  const gog = parseGogMetadata(await json('https://api.gog.com/products/1207658695?expand=downloads'), '1207658695', Date.now());
  assert.ok(gog.platforms?.includes('macos'));
  const steam = parseSteamMetadata(await json('https://store.steampowered.com/api/appdetails?appids=620&filters=platforms'), '620', Date.now());
  assert.ok(steam.platforms?.includes('windows'));
  const epic = parseEpicArtwork(await json('https://gamesdb.gog.com/platforms/epic/external_releases/Fortnite'), 'Fortnite', Date.now());
  assert.ok(epic.cover);
  assert.equal(epic.platforms, undefined);
  for (const url of [gog.cover, epic.cover, 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/620/library_600x900.jpg']) {
    assert.ok(url);
    const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15000), redirect: 'error' });
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type')?.startsWith('image/'));
  }
  console.log(JSON.stringify({ gogPlatforms: gog.platforms, steamPlatforms: steam.platforms, artworkResponses: 3, epicPlatformSupport: 'unknown' }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
