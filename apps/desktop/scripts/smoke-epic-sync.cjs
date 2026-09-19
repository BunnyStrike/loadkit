/* eslint-disable @typescript-eslint/no-require-imports -- Native Electron harness loads the built CommonJS entry after fixture setup. */
// Isolated native-app smoke test. Uses only fixture identities and a local HTTP server.
const { app, safeStorage } = require('electron');
const { mkdtempSync, mkdirSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const profile = mkdtempSync('/tmp/loadkit-epic-sync-smoke-');
app.setPath('userData', profile);
mkdirSync(join(profile, 'loadkit'), { recursive: true });
// Seed public metadata so this account fixture never queries a real store product.
writeFileSync(join(profile, 'loadkit', 'game-metadata.json'), JSON.stringify({
  'epic:123': { checkedAt: Date.now(), cover: 'https://images.gog.com/17979781dd40f7f7b36f776681d1883c12bbb971215e54becf93fb811603c720.jpg?namespace=gamesdb' },
}));
let snapshot = {
  revision: randomUUID(),
  connection: {
    userId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    username: 'Fixture Epic',
    generation: randomUUID(),
  },
  games: [{ appId: '123', name: 'Fixture Game' }],
  receivedAt: new Date().toISOString(),
};
let deletes = 0;
const syncSettings = { steam: true, gog: true, epic: true };
const requests = [];
const server = createServer(async (req, res) => {
  requests.push({ method: req.method, url: req.url });
  res.setHeader('content-type', 'application/json');
  if (req.url === '/fixture-games') return res.end(JSON.stringify({ games: [{ id: 'fixture', name: 'Fixture Game', epicId: '123', art: {}, recipes: [], appleSilicon: [{ store: 'epic', result: 'native', evidence: 'verified', chip: 'M2 (fixture)', macosVersion: '15.1', gameVersion: 'fixture-build', checkedOn: new Date(Date.now() - 86400000).toISOString(), sourceUrl: 'https://example.test/fixture', notes: 'Synthetic UI test only. Not evidence about Fortnite.' }] }] }));
  if (req.url === '/auth/get-session')
    res.end(
      JSON.stringify({
        user: {
          id: 'fixture-loadkit-user',
          email: 'fixture@example.test',
          name: 'Sync Test',
        },
      }),
    );
  else if (req.url === '/api/me/account-sync') {
    if (req.headers.authorization !== 'Bearer fixture-loadkit-session') {
      res.statusCode = 401;
      return res.end('{}');
    }
    if (req.method === 'PUT') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString());
      syncSettings[input.store] = input.enabled;
    }
    res.end(JSON.stringify(syncSettings));
  } else if (req.url === '/api/me/gog')
    res.end(
      JSON.stringify({
        revision: null,
        connection: null,
        games: [],
        receivedAt: null,
      }),
    );
  else if (req.url === '/api/me/epic') {
    if (req.headers.authorization !== 'Bearer fixture-loadkit-session') {
      res.statusCode = 401;
      return res.end('{}');
    }
    if (req.method === 'DELETE') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      if (
        JSON.parse(Buffer.concat(chunks).toString()).expectedRevision !==
        snapshot.revision
      ) {
        res.statusCode = 409;
        return res.end('{}');
      }
      deletes++;
      snapshot = {
        revision: randomUUID(),
        connection: null,
        games: [],
        receivedAt: new Date().toISOString(),
      };
    }
    res.end(JSON.stringify(snapshot));
  } else if (req.url === '/api/me/steam')
    res.end(
      JSON.stringify({
        configured: false,
        connection: null,
        games: [],
        source: 'live',
      }),
    );
  else res.end(JSON.stringify({ favorites: [], recent: [] }));
});
let finished = false;
function finish(pass, detail) {
  if (finished) return;
  finished = true;
  console.log(JSON.stringify({ pass, ...detail }));
  server.close();
  app.exit(pass ? 0 : 1);
}
process.on('uncaughtException', error => finish(false, { reason: error.message }));
process.on('unhandledRejection', error => finish(false, { reason: String(error) }));
const timeout = setTimeout(() => finish(false, { reason: 'timeout' }), 45000);
const pause = () => new Promise((resolve) => setTimeout(resolve, 150));
app.whenReady().then(() => {
  mkdirSync(join(profile, 'loadkit'), { recursive: true });
  writeFileSync(
    join(profile, 'loadkit/session.bin'),
    safeStorage.encryptString('fixture-loadkit-session'),
  );
});
app.on('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', async () => {
    if (win.webContents.getURL().startsWith('https:')) return;
    const click = (label) =>
      win.webContents.executeJavaScript(
        `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim().toLowerCase()===${JSON.stringify(label.toLowerCase())});if(!b)return false;b.click();return true;})()`,
      );
    const waitFor = async (fn) => {
      for (let i = 0; i < 100; i++) {
        if (await fn()) return;
        await pause();
      }
      throw new Error('UI timed out');
    };
    try {
      const rejectedPlan = await win.webContents.executeJavaScript(`window.loadkit.planRecipeApply({ recipe: { id: 'untrusted-fixture', steps: [] }, gameKey: 'epic:not-installed-fixture', installDir: '/tmp/not-an-installed-game' })`);
      if (rejectedPlan.planned.length !== 0 || rejectedPlan.refused.length !== 1) throw new Error('Unqualified recipe was not refused');
      await waitFor(async () => {
        await click('Turn off');
        return click('Account');
      });
      await waitFor(() =>
        win.webContents.executeJavaScript(
          `document.body.innerText.includes('Saved to your Loadkit account.')`,
        ),
      );
      const originalBounds = win.getBounds();
      win.setSize(900, 720);
      await pause();
      await pause();
      const overflow = await win.webContents.executeJavaScript(`(() => { const root = document.querySelector('.app-shell'); return root && root.scrollWidth > root.clientWidth + 1; })()`);
      if (overflow) throw new Error('Account content overflows the narrow layout');
      writeFileSync(join(profile, 'account-narrow.png'), (await win.capturePage()).toPNG());
      win.setBounds(originalBounds);
      await pause();
      await click('Settings');
      await waitFor(() => win.webContents.executeJavaScript(`document.body.innerText.includes('Suggested game folder')`));
      writeFileSync(join(profile, 'settings.png'), (await win.capturePage()).toPNG());
      const storage = await win.webContents.executeJavaScript('window.loadkit.gameStorage.get()');
      if (storage.remembered || storage.selected.status !== 'available' || storage.selected.freeBytes <= 0) throw new Error('Storage default unavailable');
      await click('Account');
      await waitFor(() => win.webContents.executeJavaScript(`document.body.innerText.includes('Saved to your Loadkit account.')`));

      await waitFor(() =>
        win.webContents.executeJavaScript(
          `document.querySelectorAll('[role="switch"][aria-checked="true"]').length === 3`,
        ),
      );
      await win.webContents.executeJavaScript(
        `document.querySelector('[aria-label="Sync Epic library"]').click()`,
      );
      await waitFor(() =>
        win.webContents.executeJavaScript(
          `document.querySelector('[aria-label="Sync Epic library"]').getAttribute('aria-checked') === 'false'`,
        ),
      );
      if (syncSettings.epic || !syncSettings.steam || deletes !== 0)
        throw new Error('Pause changed another account or disconnected');
      await win.webContents.executeJavaScript(
        `document.querySelector('[aria-label="Sync Epic library"]').click()`,
      );
      await waitFor(() =>
        win.webContents.executeJavaScript(
          `document.querySelector('[aria-label="Sync Epic library"]').getAttribute('aria-checked') === 'true'`,
        ),
      );
      const state = await win.webContents.executeJavaScript(
        'window.loadkit.epic.getLibrary()',
      );
      if (
        state.source !== 'cloud' ||
        state.authorizedOnDevice !== false ||
        state.games.length !== 1
      )
        throw new Error('Cloud-only state incorrect');
      await win.webContents.executeJavaScript(
        `document.querySelector('section[aria-label="Epic connection"]').scrollIntoView({block:'center'})`,
      );
      await new Promise((resolve) => setTimeout(resolve, 600));
      await win.webContents.executeJavaScript(`document.querySelectorAll('*').forEach(e => { if (e.scrollTop) e.scrollTop = 0; });`);
      await pause();
      const screenshot = join(profile, 'account-cloud.png');
      writeFileSync(screenshot, (await win.capturePage()).toPNG());
      await click('Games');
      await waitFor(() => win.webContents.executeJavaScript(`document.body.innerText.includes('Get Battle.net') || document.body.innerText.includes('Open Battle.net')`));
      await waitFor(() => click('Epic'));
      await waitFor(() => win.webContents.executeJavaScript(`document.body.innerText.includes('Fixture Game')`));
      await win.webContents.executeJavaScript(`(() => {
        const input = document.querySelector('[data-searchfield]');
        if (!input) throw new Error('Games search missing');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'no-such-game');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitFor(() => win.webContents.executeJavaScript(`document.body.innerText.includes('No games match your search and filters.')`));
      await win.webContents.executeJavaScript(`(() => {
        const input = document.querySelector('[data-searchfield]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Fixture');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitFor(() => win.webContents.executeJavaScript(`document.body.innerText.includes('Fixture Game')`));
      await click('Refresh');
      await waitFor(() => win.webContents.executeJavaScript(`document.body.innerText.includes('Fixture Game') && !document.body.innerText.includes('Refreshing…')`));
      await click('Mac');
      await waitFor(() => win.webContents.executeJavaScript(`!document.body.innerText.includes('Fixture Game')`));
      await click('Unknown platform');
      await waitFor(() => win.webContents.executeJavaScript(`document.body.innerText.includes('Fixture Game')`));
      await click('All platforms');
      await waitFor(() => win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('img')).some(image => image.src.includes('images.gog.com') && image.complete && image.naturalWidth > 0)`));
      await click('Apple Silicon: verified');
      await waitFor(() => win.webContents.executeJavaScript(`document.body.innerText.includes('Fixture Game')`));
      await click('Apple Silicon: reported');
      await waitFor(() => win.webContents.executeJavaScript(`!document.body.innerText.includes('Fixture Game')`));
      await click('Apple Silicon: verified');
      await waitFor(() => win.webContents.executeJavaScript(`document.body.innerText.includes('Apple Silicon · Loadkit verified')`));
      await win.webContents.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
      const gamesScreenshot = join(profile, 'games-filter.png');
      writeFileSync(gamesScreenshot, (await win.capturePage()).toPNG());
      await click('Account');
      await waitFor(() => win.webContents.executeJavaScript(`document.body.innerText.includes('Saved to your Loadkit account.')`));
      if (!(await click('Disconnect Epic everywhere…')))
        throw new Error('Missing global remove');
      await waitFor(() => click('Keep Epic connected'));
      if (deletes !== 0) throw new Error('Cancelled removal mutated account');
      await click('Disconnect Epic everywhere…');
      await waitFor(() => click('Disconnect Epic everywhere'));
      await waitFor(() =>
        win.webContents.executeJavaScript(
          `document.body.innerText.toLowerCase().includes('connect epic') && !document.body.innerText.includes('Fixture Epic')`,
        ),
      );
      clearTimeout(timeout);
      finish(deletes === 1, {
        recipeQualificationRefusal: true,
        gameStorageDefault: true,
        gamesSearchStoreFilterRefresh: true,
        gamesScreenshot,
        defaultOnSyncToggles: true,
        pauseAndResume: true,
        cloudOnlyBrowsing: true,
        confirmationBoundary: true,
        globalDisconnect: deletes === 1,
        screenshot,
      });
    } catch (error) {
      writeFileSync(
        join(profile, 'failure.png'),
        (await win.capturePage()).toPNG(),
      );
      const text = await win.webContents.executeJavaScript(
        'document.body.innerText',
      );
      const state = await win.webContents.executeJavaScript(
        'window.loadkit.epic.getLibrary()',
      );
      finish(false, {
        reason: error.message,
        text,
        state,
        requests,
        screenshot: join(profile, 'failure.png'),
      });
    }
  });
});
server.listen(0, '127.0.0.1', () => {
  process.env.LOADKIT_API_BASE = `http://127.0.0.1:${server.address().port}`;
  process.env.LOADKIT_GAMES_URL = `${process.env.LOADKIT_API_BASE}/fixture-games`;
  require('../out/main/index.js');
});
