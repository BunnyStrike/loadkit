import { useEffect, useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { DeveloperStatus, DeveloperToolId, DeveloperToolsStatus, DoctorReport, LoadkitApi } from '@shared/types';
import { FocusButton } from '../FocusButton';
import { QrCode } from '../QrCode';
import { useFocusScroll } from '../../lib/useFocusScroll';

type Api = LoadkitApi['developer'];

export const toolSwitchKey = (id: DeveloperToolId) => `settings-developer-tool-${id}`;
export const FIRST_TOOL_FOCUS_KEY = toolSwitchKey('logs');

const TOOLS: Array<{ id: DeveloperToolId; label: string; description: string }> = [
  { id: 'logs', label: 'Logs', description: "See and export Loadkit's recent logs." },
  { id: 'doctor', label: 'Device check', description: 'Checks SSH, Tailscale, sleep and controllers. Reads only, changes nothing.' },
  { id: 'keepAwake', label: 'Keep awake', description: 'Stops this device sleeping while Loadkit is open, and shows its Wake-on-LAN details.' },
  { id: 'shell', label: 'Remote shell', description: 'Steps to reach this device over Tailscale SSH.' },
  { id: 'push', label: 'Push builds', description: 'Test your own games, builds and recipes, copied here over SSH.' },
  { id: 'agent', label: 'Agent control', description: 'Lets a script or AI agent read the screen and press buttons, over SSH with a token.' },
];

const panel = 'rounded-tile border border-line bg-surface/80 p-5';
const heading = 'font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg';
const code = 'block break-all font-mono text-[0.92em] text-fg';

function ToolSwitch({ id, label, description, on, onPress }: { id: DeveloperToolId; label: string; description: string; on: boolean; onPress: () => void }) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ focusKey: toolSwitchKey(id), onEnterPress: onPress, onFocus: centerOnFocus });
  return (
    <button ref={ref} type="button" onClick={onPress} role="switch" aria-checked={on} data-testid={`developer-tool-${id}`} data-focusable="true"
      className={`focus-ring flex w-full items-center justify-between gap-4 rounded-sm2 border border-line bg-surface px-4 py-3 text-left transition-colors hover:border-line-strong ${focused ? 'is-focused' : ''}`}>
      <span>
        <span className="block font-display text-[0.85em] font-medium text-fg">{label}</span>
        <span className="mt-0.5 block text-[0.78em] text-muted">{description}</span>
      </span>
      <span aria-hidden className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${on ? 'bg-accent' : 'bg-surface-2'}`}>
        <span className={`h-5 w-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-5' : 'translate-x-0'}`} />
      </span>
    </button>
  );
}

const STATE_TEXT = { ok: 'OK', warn: 'Check', fail: 'Missing', unknown: 'Unknown' } as const;
const STATE_TONE = { ok: 'text-accent', warn: 'text-warn', fail: 'text-danger', unknown: 'text-muted' } as const;

/** The host another computer would use to reach this one, best first. */
function reachHost(report: DoctorReport | null, status: DeveloperStatus): string {
  return report?.tailscale.dnsName ?? report?.tailscale.ipv4 ?? status.access.address ?? 'this-device';
}

export function DeveloperTools({ status, api }: { status: DeveloperStatus; api: Api }) {
  const tools: DeveloperToolsStatus | undefined = status.tools;
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [logs, setLogs] = useState<{ lines: string[]; engineNote: string } | null>(null);
  /** The pushed game whose Remove was pressed once: the second press deletes its builds. */
  const [removing, setRemoving] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const on = tools?.on;
  const wantsReport = !!on && (on.doctor || on.shell || on.keepAwake);
  const runChecks = () => {
    setChecking(true);
    void api.runDoctor().then(setReport).catch(() => setError('Could not run the device check.')).finally(() => setChecking(false));
  };
  // The first time a tool that shows the check is on, run it once.
  useEffect(() => {
    if (!wantsReport || report) return;
    let live = true;
    void api.runDoctor().then((r) => { if (live) setReport(r); }).catch(() => { if (live) setError('Could not run the device check.'); });
    return () => { live = false; };
  }, [wantsReport]); // eslint-disable-line react-hooks/exhaustive-deps
  const refreshLogs = () => { void api.getLogs().then(setLogs).catch(() => setError('Could not read the logs.')); };
  useEffect(() => { if (on?.logs) refreshLogs(); }, [on?.logs]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!tools || !on) return null;

  const run = (p: Promise<{ ok: true } | { ok: false; error: string }>) => {
    setError(null);
    void p.then((r) => { if (!r.ok) setError(r.error); }).catch(() => setError('Could not reach Loadkit.'));
  };
  const toggle = (id: DeveloperToolId) => run(api.setTool(id, !on[id]));
  const exportLogs = () => {
    setError(null);
    setExported(null);
    void api.exportLogs().then((r) => (r.ok ? setExported(r.path) : setError(r.error))).catch(() => setError('Could not reach Loadkit.'));
  };
  const host = reachHost(report, status);
  const user = status.access.user || 'deck';
  const ts = report?.tailscale;

  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Developer tools" className={panel}>
        <h2 className={heading}>Tools</h2>
        <p className="mt-1.5 text-[0.82em] text-muted">Each tool has its own switch. Only Agent control listens, and only on a local socket that needs an SSH login and a token.</p>
        <div className="mt-3 flex flex-col gap-2">
          {TOOLS.map((t) => <ToolSwitch key={t.id} {...t} on={on[t.id]} onPress={() => toggle(t.id)} />)}
        </div>
        {error && <p role="alert" data-testid="developer-tools-error" className="mt-3 text-[0.82em] text-danger">{error}</p>}
      </section>

      {on.logs && (
        <section aria-label="Logs" data-testid="developer-logs" className={panel}>
          <h2 className={heading}>Logs</h2>
          <p className="mt-1.5 text-[0.82em] text-muted">{logs?.engineNote}</p>
          <pre className="mt-3 max-h-[16em] overflow-auto whitespace-pre-wrap break-all rounded-sm2 bg-bg/60 p-3 font-mono text-[0.72em] text-fg">
            {logs ? (logs.lines.length ? logs.lines.slice(-60).join('\n') : 'Nothing logged yet.') : 'Loading…'}
          </pre>
          <div className="mt-3 flex flex-wrap gap-3">
            <FocusButton scrollOnFocus onPress={refreshLogs}>Refresh</FocusButton>
            <FocusButton scrollOnFocus variant="ghost" onPress={exportLogs}>Export to a file</FocusButton>
          </div>
          {exported && <p role="status" data-testid="developer-logs-exported" className="mt-2 text-[0.82em] text-muted">Saved to <code className="break-all font-mono text-fg">{exported}</code></p>}
        </section>
      )}

      {on.doctor && (
        <section aria-label="Device check" data-testid="developer-doctor" className={panel}>
          <h2 className={heading}>Device check</h2>
          {!report && <p className="mt-2 text-[0.85em] text-muted">{checking ? 'Checking…' : 'No results yet.'}</p>}
          {report && (
            <ul className="mt-2 list-none space-y-2.5 p-0 text-[0.85em]">
              {report.checks.map((c) => (
                <li key={c.id} data-testid={`developer-check-${c.id}`}>
                  <span className={`mr-2 font-display font-semibold uppercase ${STATE_TONE[c.state]}`}>{STATE_TEXT[c.state]}</span>
                  <span className="text-fg">{c.label}</span>
                  <span className="text-muted">: {c.detail}</span>
                  {c.fix && <span className="mt-1 block text-muted">To fix it, run in a terminal: <code className="break-all font-mono text-fg">{c.fix}</code></span>}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3"><FocusButton scrollOnFocus onPress={runChecks} disabled={checking}>Check again</FocusButton></div>
        </section>
      )}

      {on.keepAwake && (
        <section aria-label="Keep awake" data-testid="developer-keep-awake" className={panel}>
          <h2 className={heading}>Keep awake and Wake-on-LAN</h2>
          <p className="mt-2 text-[0.85em] text-muted">
            {tools.keepAwake.active ? 'This device stays awake while Loadkit is open.' : (tools.keepAwake.error ?? 'Keep awake is starting…')}
          </p>
          {report?.wakeOnLan.mac && (
            <div className="mt-2 text-[0.85em]">
              <p className="text-muted">To wake it from another computer on the same network:</p>
              <code className={code}>wakeonlan {report.wakeOnLan.mac}</code>
              <p className="mt-1 text-muted">Network: {report.wakeOnLan.interface}{report.wakeOnLan.wol ? ` · Wake-on: ${report.wakeOnLan.wol}` : ''}</p>
            </div>
          )}
          {report && !report.wakeOnLan.mac && <p className="mt-2 text-[0.85em] text-muted">No wired network address found for Wake-on-LAN.</p>}
        </section>
      )}

      {on.shell && (
        <section aria-label="Remote shell" data-testid="developer-shell" className={panel}>
          <h2 className={heading}>Remote shell</h2>
          {!ts && <p className="mt-2 text-[0.85em] text-muted">{checking ? 'Checking Tailscale…' : 'Run the check to see Tailscale.'}</p>}
          {ts?.running && ts.sshCommand && (
            <div className="mt-3 flex flex-wrap items-start gap-5">
              <QrCode text={ts.sshCommand} alt="QR code of the Tailscale ssh command" size={140} />
              <div className="min-w-0 text-[0.85em]">
                <p className="text-muted">Tailscale is connected. From any computer on your tailnet:</p>
                <code data-testid="developer-shell-command" className={code}>{ts.sshCommand}</code>
                {ts.ssh === false && <p className="mt-2 text-muted">Tailscale SSH is off. In Desktop Mode, run <code className="font-mono text-fg">sudo tailscale set --ssh</code> in Konsole.</p>}
              </div>
            </div>
          )}
          {ts && !ts.running && (
            <div className="mt-2 text-[0.85em]">
              <p className="text-muted">{ts.installed ? 'Tailscale is installed but not connected. In Desktop Mode, open Konsole and run:' : "Tailscale isn't installed. In Desktop Mode, open Konsole and run these, one at a time:"}</p>
              {!ts.installed && (
                <>
                  <code className={code}>git clone https://github.com/tailscale-dev/deck-tailscale.git ~/deck-tailscale</code>
                  <code className={code}>sudo -i</code>
                  <code className={code}>cd ~{user}/deck-tailscale &amp;&amp; bash tailscale.sh</code>
                  <code className={code}>source /etc/profile.d/tailscale.sh</code>
                </>
              )}
              <code className={code}>tailscale up --qr --operator={user} --ssh</code>
              <p className="mt-2 text-muted">Scan the QR code it shows with your phone and sign in. Then come back and press Check again. The installer is Tailscale's own script for SteamOS; it needs a sudo password (run passwd once if you don't have one).</p>
            </div>
          )}
          <p className="mt-3 text-[0.82em] text-muted">No Tailscale? LAN SSH below works on your home network with a key you pair from this screen.</p>
          {!on.doctor && <div className="mt-3"><FocusButton scrollOnFocus onPress={runChecks} disabled={checking}>Check again</FocusButton></div>}
        </section>
      )}

      {on.push && (
        <section aria-label="Push builds" data-testid="developer-push" className={panel}>
          <h2 className={heading}>Push builds</h2>
          <p className="mt-1.5 text-[0.82em] text-muted">Copy a test build or a recipe here over SSH. Nothing in the inbox runs or installs by itself.</p>
          {tools.push.inboxPath && (
            <div className="mt-2 text-[0.85em]">
              <code data-testid="developer-push-command" className={code}>scp Loadkit.AppImage {user}@{host}:{tools.push.inboxPath}/builds/</code>
              <code className={code}>scp my-recipe.json {user}@{host}:{tools.push.inboxPath}/recipes/</code>
            </div>
          )}
          {tools.push.error && <p role="alert" className="mt-2 text-[0.82em] text-danger">{tools.push.error}</p>}
          <h3 className="mt-4 font-display text-[0.82em] font-semibold uppercase tracking-wider text-muted">Games</h3>
          <p className="mt-1 text-[0.8em] text-muted">Your own games, sent with push-game from another computer. They show in the library, and each one plays the newest build of its track. The last 3 builds of a track are kept.</p>
          <code data-testid="developer-push-game-command" className={code}>node push-game.mjs push --to {user}@{host} --game my-game --track dev --dir build/linux --exec MyGame.x86_64</code>
          {!tools.push.games?.length && <p className="mt-1 text-[0.85em] text-muted">No games yet.</p>}
          <ul className="mt-1 list-none space-y-3 p-0 text-[0.85em]">
            {tools.push.games?.map((g) => {
              const newest = g.tracks.find((t) => t.name === g.track)?.builds[0];
              return (
                <li key={g.id} data-testid={`developer-game-${g.id}`} className="flex flex-wrap items-center justify-between gap-3">
                  <span className="min-w-0 break-words">
                    <span className="text-fg">{g.name}</span>
                    <span className={newest && !newest.valid ? 'text-danger' : 'text-muted'}>
                      {' · '}{g.running ? `Running ${g.running.track} ${g.running.build}` : `${g.track}${newest ? ` ${newest.build}` : ''}`}
                      {newest?.problem && `: ${newest.problem}`}
                    </span>
                    {newest?.notes && <span className="block text-muted">{newest.notes}</span>}
                  </span>
                  <span className="flex flex-wrap gap-2">
                    {g.running
                      ? <FocusButton scrollOnFocus onPress={() => run(api.stopPushedGame(g.id))}>Stop</FocusButton>
                      : <FocusButton scrollOnFocus onPress={() => run(api.playPushedGame(g.id))}>Play</FocusButton>}
                    {g.tracks.filter((t) => t.name !== g.track).map((t, i) => (
                      // Keyed by place, so the button keeps the focus when its track changes.
                      <FocusButton key={i} scrollOnFocus variant="ghost" onPress={() => run(api.followTrack(g.id, t.name))}>Switch to {t.name}</FocusButton>
                    ))}
                    {!g.running && <FocusButton scrollOnFocus variant="ghost" onPress={() => {
                      if (removing !== g.id) { setRemoving(g.id); return; }
                      setRemoving(null);
                      run(api.removePushedGame(g.id));
                    }}>{removing === g.id ? 'Press again to delete every build' : 'Remove'}</FocusButton>}
                  </span>
                </li>
              );
            })}
          </ul>
          <h3 className="mt-4 font-display text-[0.82em] font-semibold uppercase tracking-wider text-muted">Loadkit builds</h3>
          {tools.push.builds.length === 0 && <p className="mt-1 text-[0.85em] text-muted">No builds yet.</p>}
          <ul className="mt-1 list-none space-y-2 p-0 text-[0.85em]">
            {tools.push.builds.map((b) => (
              <li key={b.name} data-testid={`developer-build-${b.name}`} className="flex flex-wrap items-center justify-between gap-3">
                <span className="min-w-0 break-all">
                  <span className="font-mono text-fg">{b.name}</span>
                  <span className="text-muted"> · {(b.size / 1024 ** 2).toFixed(1)} MB{b.valid ? ` · sha256 ${b.sha256.slice(0, 12)}…` : ` · ${b.problem}`}</span>
                </span>
                <span className="flex gap-2">
                  {b.valid && <FocusButton scrollOnFocus disabled={!!tools.push.runBlocked} onPress={() => run(api.runBuild(b.name))}>Run this build</FocusButton>}
                  <FocusButton scrollOnFocus variant="ghost" onPress={() => run(api.removePushed('build', b.name))}>Remove</FocusButton>
                </span>
              </li>
            ))}
          </ul>
          {tools.push.runBlocked && tools.push.builds.some((b) => b.valid) && <p className="mt-2 text-[0.82em] text-muted">{tools.push.runBlocked}</p>}
          <h3 className="mt-4 font-display text-[0.82em] font-semibold uppercase tracking-wider text-muted">Recipes</h3>
          <p className="mt-1 text-[0.8em] text-muted">Pushed recipes are checked against the recipe format, not installed. Loadkit only installs recipes from the signed catalog.</p>
          {tools.push.recipes.length === 0 && <p className="mt-1 text-[0.85em] text-muted">No recipes yet.</p>}
          <ul className="mt-1 list-none space-y-2 p-0 text-[0.85em]">
            {tools.push.recipes.map((r) => (
              <li key={r.name} data-testid={`developer-recipe-${r.name}`} className="flex flex-wrap items-center justify-between gap-3">
                <span className="min-w-0 break-all">
                  <span className="font-mono text-fg">{r.name}</span>
                  <span className={r.valid ? 'text-muted' : 'text-danger'}> · {r.valid ? `Valid: ${r.title} (${r.steps} step${r.steps === 1 ? '' : 's'})` : r.problem}</span>
                </span>
                <FocusButton scrollOnFocus variant="ghost" onPress={() => run(api.removePushed('recipe', r.name))}>Remove</FocusButton>
              </li>
            ))}
          </ul>
          <div className="mt-3"><FocusButton scrollOnFocus variant="ghost" onPress={() => run(api.rescanInbox())}>Check the inbox now</FocusButton></div>
        </section>
      )}

      {on.agent && (
        <section aria-label="Agent control" data-testid="developer-agent" className={panel}>
          <h2 className={heading}>Agent control</h2>
          {!tools.agent.listening && <p className="mt-2 text-[0.85em] text-muted">{tools.agent.error ?? 'Starting…'}</p>}
          {tools.agent.listening && tools.agent.socketPath && tools.agent.tokenPath && (
            <div className="mt-2 text-[0.85em]">
              <p className="text-muted">Listening on a local socket. From another computer, over SSH:</p>
              <code data-testid="developer-agent-command" className={code}>{`ssh ${user}@${host} 'curl -s --unix-socket ${tools.agent.socketPath} -H "Authorization: Bearer $(cat ${tools.agent.tokenPath})" http://agent/v1/state'`}</code>
              <p className="mt-2 text-muted">It can read the screen (GET /v1/state, /v1/screenshot, /v1/logs), press controller buttons (POST /v1/input), open a screen (POST /v1/navigate) and press a button by its test id (POST /v1/press). It can press any button on screen that a person could reach, but not the Developer settings, and its controller presses wait while a game has the controller. Only use it with a script or agent you trust.</p>
              <p className="mt-1 text-muted">While Push builds is on, it can also list, play and stop the games you pushed, and read what they print (/v1/games).</p>
              {tools.agent.lastUsedAt && <p className="mt-1 text-muted">Last used {new Date(tools.agent.lastUsedAt).toLocaleTimeString()}.</p>}
            </div>
          )}
          <div className="mt-3"><FocusButton scrollOnFocus variant="ghost" disabled={!tools.agent.listening} onPress={() => run(api.rotateAgentToken())}>Make a new token</FocusButton></div>
        </section>
      )}
    </div>
  );
}
