import { DEVELOPER_TOOL_IDS, type DeveloperAccessResult, type DeveloperExportResult, type DeveloperLogs, type DeveloperToolId, type DeveloperToolsStatus, type DoctorReport } from '../../../shared/types';
import type { DeveloperStore } from '../store';
import type { AgentServer } from './agent-server';
import type { KeepAwake } from './keep-awake';
import type { PushInbox } from './push-inbox';
import type { PushedGames } from './pushed-games';
import { ENGINE_NOTE, type RecentLogs } from './recent-logs';

/** How often the push inbox is re-read while the push tool is on. */
export const INBOX_POLL_MS = 5_000;

export interface DeveloperToolsDeps {
  store: DeveloperStore;
  keepAwake: KeepAwake;
  agent: AgentServer;
  inbox: PushInbox;
  games: PushedGames;
  recentLogs: RecentLogs;
  exportLogs: (lines: string[]) => DeveloperExportResult;
  doctor: () => Promise<DoctorReport>;
  /** Starts a pushed AppImage in place of this Loadkit (this one quits). */
  runBuild: (path: string) => Promise<DeveloperAccessResult>;
  /** Why a pushed build can't be run right now (Game Mode), or null. */
  runBlocked: () => string | null;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
  now: () => number;
}

const NOT_ON = (label: string): DeveloperAccessResult => ({ ok: false, error: `Turn on ${label} first.` });

/** The developer tools behind their own switches (LOAD-171). Every tool starts off, none of them
 *  can be on while developer mode is off, and turning developer mode off turns them all off. */
export function createDeveloperTools(deps: DeveloperToolsDeps) {
  const listeners = new Set<() => void>();
  const emit = (): void => { for (const l of [...listeners]) l(); };
  let poll: unknown;
  let scanning: Promise<void> | undefined;

  const on = (): Record<DeveloperToolId, boolean> => deps.store.read().tools;
  const record = (event: 'tool-on' | 'tool-off', tool: DeveloperToolId): void => {
    try { deps.store.appendHistory({ at: deps.now(), event, detail: tool }); } catch { /* best effort */ }
  };

  const scan = (): Promise<void> => {
    if (!scanning) scanning = deps.inbox.scan().finally(() => { scanning = undefined; emit(); });
    return scanning;
  };
  const startPoll = (): void => {
    if (poll !== undefined) return;
    const both = (): void => { deps.games.scan(); void scan(); };
    both();
    poll = deps.setInterval(both, INBOX_POLL_MS);
  };
  const stopPoll = (): void => {
    if (poll !== undefined) deps.clearInterval(poll);
    poll = undefined;
    deps.inbox.clear();
    deps.games.clear();
  };

  /** Make the running side match one switch. */
  const apply = async (tool: DeveloperToolId, value: boolean): Promise<void> => {
    if (tool === 'keepAwake') { if (value) deps.keepAwake.start(); else deps.keepAwake.stop(); }
    if (tool === 'agent') { if (value) await deps.agent.start(); else await deps.agent.stop(); }
    if (tool === 'push') { if (value) startPoll(); else { stopPoll(); void deps.games.stopAll(); } }
  };

  return {
    status(): DeveloperToolsStatus {
      const runBlocked = deps.runBlocked();
      return {
        on: on(),
        keepAwake: deps.keepAwake.state(),
        agent: deps.agent.state(),
        push: { ...(on().push ? { ...deps.inbox.state(), games: deps.games.list() } : { builds: [], recipes: [] }), ...(runBlocked ? { runBlocked } : {}) },
      };
    },
    async setTool(tool: unknown, value: unknown): Promise<DeveloperAccessResult> {
      if (typeof tool !== 'string' || !(DEVELOPER_TOOL_IDS as readonly string[]).includes(tool) || typeof value !== 'boolean') return { ok: false, error: 'Invalid request' };
      const file = deps.store.read();
      if (value && !file.unlocked) return { ok: false, error: 'Turn on developer mode first.' };
      const id = tool as DeveloperToolId;
      if (file.tools[id] === value) return { ok: true };
      deps.store.write({ tools: { ...file.tools, [id]: value } });
      record(value ? 'tool-on' : 'tool-off', id);
      await apply(id, value);
      emit();
      if (id === 'agent' && value && deps.agent.state().error) return { ok: false, error: deps.agent.state().error! };
      return { ok: true };
    },
    /** Developer mode was turned off: every tool off, nothing left running. */
    async allOff(): Promise<void> {
      const file = deps.store.read();
      for (const id of DEVELOPER_TOOL_IDS) await apply(id, false);
      deps.store.write({ tools: Object.fromEntries(DEVELOPER_TOOL_IDS.map(i => [i, false])) as Record<DeveloperToolId, boolean> });
      if (DEVELOPER_TOOL_IDS.some(id => file.tools[id])) emit();
    },
    /** At startup: bring back the tools the person left on (only while developer mode is on). */
    async resume(): Promise<void> {
      const file = deps.store.read();
      if (!file.unlocked) return;
      for (const id of DEVELOPER_TOOL_IDS) if (file.tools[id]) await apply(id, true);
      emit();
    },
    /** Loadkit is quitting. The switches stay as they are for next time. */
    async shutdown(): Promise<void> {
      deps.keepAwake.stop();
      stopPoll();
      await deps.agent.stop();
    },
    getLogs(): DeveloperLogs {
      if (!on().logs) return { lines: [], engineNote: ENGINE_NOTE };
      return { lines: deps.recentLogs.snapshot(), engineNote: ENGINE_NOTE };
    },
    exportLogs(): DeveloperExportResult {
      if (!on().logs) return { ok: false, error: 'Turn on Logs first.' };
      return deps.exportLogs(deps.recentLogs.snapshot());
    },
    async runDoctor(): Promise<DoctorReport | null> {
      const t = on();
      if (!t.doctor && !t.shell && !t.keepAwake) return null;
      return deps.doctor();
    },
    async rescanInbox(): Promise<DeveloperAccessResult> {
      if (!on().push) return NOT_ON('Push builds');
      deps.games.scan();
      await scan();
      return { ok: true };
    },
    async removePushed(kind: unknown, name: unknown): Promise<DeveloperAccessResult> {
      if (!on().push) return NOT_ON('Push builds');
      if ((kind !== 'build' && kind !== 'recipe') || typeof name !== 'string') return { ok: false, error: 'Invalid request' };
      const ok = deps.inbox.remove(kind, name);
      emit();
      return ok ? { ok: true } : { ok: false, error: "Couldn't remove that file." };
    },
    async runBuild(name: unknown): Promise<DeveloperAccessResult> {
      if (!on().push) return NOT_ON('Push builds');
      if (typeof name !== 'string') return { ok: false, error: 'Invalid request' };
      const blocked = deps.runBlocked();
      if (blocked) return { ok: false, error: blocked };
      // Re-read the inbox first: the file must still be there, unchanged and valid.
      await scan();
      const build = deps.inbox.state().builds.find(b => b.name === name);
      if (!build?.valid) return { ok: false, error: build?.problem ?? 'That build is no longer in the inbox.' };
      return deps.runBuild(`${deps.inbox.buildsDir}/${build.name}`);
    },
    // Pushed games (LOAD-181). The person's Play and the agent both come through here.
    async playGame(id: unknown, track?: unknown, build?: unknown) {
      return on().push ? deps.games.play(id, track, build) : NOT_ON('Push builds');
    },
    async stopGame(id: unknown): Promise<DeveloperAccessResult> { return on().push ? deps.games.stop(id) : NOT_ON('Push builds'); },
    followTrack(id: unknown, track: unknown): DeveloperAccessResult { return on().push ? deps.games.follow(id, track) : NOT_ON('Push builds'); },
    removeGame(id: unknown): DeveloperAccessResult { return on().push ? deps.games.remove(id) : NOT_ON('Push builds'); },
    listGames() {
      if (!on().push) return NOT_ON('Push builds');
      deps.games.scan();
      return { ok: true as const, games: deps.games.list() };
    },
    gameLog(id: unknown) { return on().push ? deps.games.runLog(id) : NOT_ON('Push builds'); },
    async rotateAgentToken(): Promise<DeveloperAccessResult> {
      if (!on().agent) return NOT_ON('Agent control');
      return (await deps.agent.rotate()) ? { ok: true } : { ok: false, error: "Couldn't make a new token." };
    },
    /** Something a tool owns changed by itself (keep-awake ended, the agent was used). */
    notify(): void { emit(); },
    onChanged(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
export type DeveloperTools = ReturnType<typeof createDeveloperTools>;
