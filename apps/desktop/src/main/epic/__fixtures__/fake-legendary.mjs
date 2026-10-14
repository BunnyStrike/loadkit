// src/main/epic/__fixtures__/fake-legendary.mjs
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
const root = process.env.LEGENDARY_CONFIG_PATH;
const args = process.argv.slice(2).filter(a => a !== '-y');
const [command, app] = args;
const user = JSON.parse(readFileSync(join(root, 'user.json'), 'utf8'));
// Legendary runs with a scrubbed env, so tests steer the fake through <root>/fake.json.
const control = existsSync(join(root, 'fake.json')) ? JSON.parse(readFileSync(join(root, 'fake.json'), 'utf8')) : {};
const mode = control.mode ?? 'ok';
writeFileSync(join(root, 'user.json'), JSON.stringify({ access_token: 'A-rotated', refresh_token: `${user.refresh_token}-rotated`,
  expires_at: '2030-01-01T00:00:00.000Z', account_id: user.account_id, displayName: user.displayName }));
writeFileSync(join(root, 'last-args.json'), JSON.stringify(process.argv.slice(2)));
writeFileSync(join(root, 'last-env.json'), JSON.stringify(Object.keys(process.env).sort()));
if (mode === 'garble') { writeFileSync(join(root, 'user.json'), '{"refresh_token": "LEAKY-TOKEN'); process.exit(0); }
if (mode === 'delete') { rmSync(join(root, 'user.json')); process.exit(0); }
if (mode === 'fail') process.exit(1);
const err = (s) => process.stderr.write(`${s}\n`);
if (command === 'info') process.stdout.write(JSON.stringify({ game: { app_name: app, title: 'Alan Wake 2', version: '1.2.10',
  cloud_saves_supported: true, cloud_save_folder: '{AppData}/Remedy/AlanWake2/' }, install: null,
  manifest: { disk_size: 10, download_size: 5, launch_exe: 'AlanWake2.exe', build_version: '1.2.10' } }));
if (command === 'install') { err('[DLManager] INFO: = Progress: 50.00% (1/2), Running for 00:00:01'); err('[DLManager] INFO: = Progress: 100.00% (2/2), Running for 00:00:02'); }
if (command === 'verify') err(mode === 'corrupt' ? '[cli] ERROR: Verification failed, 1 file(s) corrupted, 0 file(s) are missing.' : '[cli] INFO: Verification finished successfully.');
if (command === 'launch') { mkdirSync(join(root, 'tmp'), { recursive: true }); process.stdout.write(JSON.stringify({ game_parameters: [], game_executable: 'AlanWake2.exe',
  game_directory: '/g', egl_parameters: ['-AUTH_LOGIN=unused', '-AUTH_PASSWORD=EXCHANGE', '-EpicPortal'], launch_command: [],
  working_directory: '/g', user_parameters: [], environment: {}, pre_launch_command: '', pre_launch_wait: false })); }
if (command === 'sync-saves') err(`[cli] INFO: ${control.save ?? 'Save game for "Alan Wake 2" is up to date, skipping...'}`);
