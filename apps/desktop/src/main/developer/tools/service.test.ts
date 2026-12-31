import { describe, it, expect, vi } from 'vitest';
import { createDeveloperTools } from './service';
import { toolsOff, type DeveloperFile } from '../store';
import { DEVELOPER_TOOL_IDS } from '../../../shared/types';

function mk(file: Partial<DeveloperFile> = {}) {
  let f = { unlocked: true, tools: toolsOff(), history: [] as unknown[], ...file } as unknown as DeveloperFile;
  const store = {
    read: () => f,
    write: vi.fn((p: Partial<DeveloperFile>) => { f = { ...f, ...p }; }),
    appendHistory: vi.fn(),
  };
  const keepAwake = { start: vi.fn(), stop: vi.fn(), state: vi.fn(() => ({ active: false })) };
  const agentState = { listening: false } as { listening: boolean; error?: string };
  const agent = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), rotate: vi.fn(async () => true), state: vi.fn(() => agentState) };
  const builds = [{ name: 'a.AppImage', size: 1, at: 1, sha256: 'x', valid: true }, { name: 'bad.AppImage', size: 1, at: 1, sha256: '', valid: false, problem: "Isn't an AppImage." }];
  const inbox = { scan: vi.fn(async () => {}), remove: vi.fn(() => true), clear: vi.fn(), state: vi.fn(() => ({ inboxPath: '/in', builds, recipes: [] })), buildsDir: '/in/builds', recipesDir: '/in/recipes' };
  const games = { dir: '/in/games', scan: vi.fn(), list: vi.fn(() => []), installed: vi.fn(() => []), follow: vi.fn(() => ({ ok: true })), play: vi.fn(async () => ({ ok: true, track: 'dev', build: 'b' })), stop: vi.fn(() => ({ ok: true })), runLog: vi.fn(() => ({ ok: true })), remove: vi.fn(() => ({ ok: true })), clear: vi.fn(), stopAll: vi.fn(async () => {}) };
  const recentLogs = { push: vi.fn(), snapshot: vi.fn(() => ['line']), clear: vi.fn() };
  let blocked: string | null = null;
  const deps = {
    store: store as never, keepAwake: keepAwake as never, agent: agent as never, inbox: inbox as never, games: games as never, recentLogs: recentLogs as never,
    exportLogs: vi.fn(() => ({ ok: true as const, path: '/x.log' })),
    doctor: vi.fn(async () => ({ at: 1, checks: [], tailscale: { installed: false, running: false }, wakeOnLan: {} })),
    runBuild: vi.fn(async () => ({ ok: true as const })),
    runBlocked: () => blocked,
    setInterval: vi.fn(() => 99), clearInterval: vi.fn(), now: () => 5,
  };
  const tools = createDeveloperTools(deps);
  return { tools, deps, store, keepAwake, agent, agentState, inbox, games, file: () => f, block: (b: string | null) => { blocked = b; } };
}

describe('developer tools', () => {
  it('every tool starts off and nothing runs', () => {
    const { tools, keepAwake, agent } = mk();
    expect(tools.status().on).toEqual(toolsOff());
    expect(keepAwake.start).not.toHaveBeenCalled();
    expect(agent.start).not.toHaveBeenCalled();
  });

  it('no tool can turn on while developer mode is off', async () => {
    const { tools, agent } = mk({ unlocked: false });
    expect(await tools.setTool('agent', true)).toEqual({ ok: false, error: 'Turn on developer mode first.' });
    expect(agent.start).not.toHaveBeenCalled();
  });

  it('rejects unknown tools and non-boolean values', async () => {
    const { tools } = mk();
    expect((await tools.setTool('shellRoot', true)).ok).toBe(false);
    expect((await tools.setTool('agent', 'yes')).ok).toBe(false);
  });

  it('each switch starts and stops its own tool, with history', async () => {
    const { tools, keepAwake, agent, inbox, store, deps } = mk();
    await tools.setTool('keepAwake', true);
    await tools.setTool('agent', true);
    await tools.setTool('push', true);
    expect(keepAwake.start).toHaveBeenCalled();
    expect(agent.start).toHaveBeenCalled();
    expect(inbox.scan).toHaveBeenCalled();
    expect(deps.setInterval).toHaveBeenCalledTimes(1);
    expect(store.appendHistory).toHaveBeenCalledWith({ at: 5, event: 'tool-on', detail: 'agent' });
    await tools.setTool('push', false);
    expect(deps.clearInterval).toHaveBeenCalledWith(99);
    expect(inbox.clear).toHaveBeenCalled();
  });

  it('reports an agent that could not start', async () => {
    const { tools, agentState } = mk();
    agentState.error = 'Another Loadkit agent is already running.';
    expect(await tools.setTool('agent', true)).toEqual({ ok: false, error: 'Another Loadkit agent is already running.' });
  });

  it('allOff stops everything and clears every switch', async () => {
    const { tools, keepAwake, agent, file } = mk();
    await tools.setTool('agent', true);
    await tools.setTool('keepAwake', true);
    await tools.allOff();
    expect(keepAwake.stop).toHaveBeenCalled();
    expect(agent.stop).toHaveBeenCalled();
    for (const id of DEVELOPER_TOOL_IDS) expect(file().tools[id]).toBe(false);
  });

  it('resume brings back what was left on, only while developer mode is on', async () => {
    const a = mk({ tools: { ...toolsOff(), agent: true } });
    await a.tools.resume();
    expect(a.agent.start).toHaveBeenCalled();
    const b = mk({ unlocked: false, tools: { ...toolsOff(), agent: true } });
    await b.tools.resume();
    expect(b.agent.start).not.toHaveBeenCalled();
  });

  it('logs, doctor, push and agent actions need their switch', async () => {
    const { tools, deps } = mk();
    expect(tools.getLogs().lines).toEqual([]);
    expect(tools.exportLogs().ok).toBe(false);
    expect(await tools.runDoctor()).toBeNull();
    expect((await tools.rescanInbox()).ok).toBe(false);
    expect((await tools.removePushed('build', 'a.AppImage')).ok).toBe(false);
    expect((await tools.runBuild('a.AppImage')).ok).toBe(false);
    expect((await tools.rotateAgentToken()).ok).toBe(false);
    expect(deps.doctor).not.toHaveBeenCalled();
    expect(deps.runBuild).not.toHaveBeenCalled();
    await tools.setTool('logs', true);
    expect(tools.getLogs().lines).toEqual(['line']);
    await tools.setTool('shell', true);
    expect(await tools.runDoctor()).not.toBeNull();
  });

  it('pushed games need the Push builds switch, and leave the library when it goes off', async () => {
    const { tools, games } = mk();
    const off = { ok: false, error: 'Turn on Push builds first.' };
    expect(await tools.playGame('g')).toEqual(off);
    expect(await tools.stopGame('g')).toEqual(off);
    expect(tools.followTrack('g', 'dev')).toEqual(off);
    expect(tools.removeGame('g')).toEqual(off);
    expect(tools.listGames()).toEqual(off);
    expect(tools.gameLog('g')).toEqual(off);
    expect(games.play).not.toHaveBeenCalled();
    await tools.setTool('push', true);
    expect(games.scan).toHaveBeenCalled();
    expect(await tools.playGame('g', 'dev')).toMatchObject({ ok: true });
    expect(games.play).toHaveBeenCalledWith('g', 'dev', undefined);
    // Quitting leaves a running game alone; turning the tool off closes it.
    await tools.shutdown();
    expect(games.stopAll).not.toHaveBeenCalled();
    await tools.setTool('push', false);
    expect(games.clear).toHaveBeenCalled();
    expect(games.stopAll).toHaveBeenCalled();
  });

  it('runs only a valid build that is still in the inbox, and never in Game Mode', async () => {
    const { tools, deps, inbox, block } = mk();
    await tools.setTool('push', true);
    expect(await tools.runBuild('bad.AppImage')).toEqual({ ok: false, error: "Isn't an AppImage." });
    expect(await tools.runBuild('gone.AppImage')).toEqual({ ok: false, error: 'That build is no longer in the inbox.' });
    block('Switch to Desktop Mode to run a test build.');
    expect(await tools.runBuild('a.AppImage')).toEqual({ ok: false, error: 'Switch to Desktop Mode to run a test build.' });
    block(null);
    inbox.scan.mockClear();
    expect(await tools.runBuild('a.AppImage')).toEqual({ ok: true });
    expect(inbox.scan).toHaveBeenCalled();
    expect(deps.runBuild).toHaveBeenCalledWith('/in/builds/a.AppImage');
  });
});
