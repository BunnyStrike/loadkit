import type { AgentRoute, NavIntent } from '../../../shared/types';
import { TEST_ID_RE, type AgentState, type AgentUi } from './agent-server';

/** The slice of Electron's WebContents the agent uses. */
export interface AgentWebContents {
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  capturePage(): Promise<{ toPNG(): Buffer }>;
}

const TEXT_LIMIT = 8000;
const SCRIPT_TIMEOUT_MS = 3000;

/** Reads what is on screen. Runs in the page, returns plain data, changes nothing. */
export const STATE_SCRIPT = `(() => {
  const t = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const f = document.querySelector('.is-focused');
  return {
    route: document.documentElement.dataset.loadkitRoute || null,
    focused: f ? { testId: f.getAttribute('data-testid') || undefined, text: t(f.innerText).slice(0, 300) } : null,
    title: document.title,
    text: t(document.body ? document.body.innerText : '').slice(0, ${TEXT_LIMIT}),
  };
})()`;

/** Ids the agent may never press: developer mode's own controls, so an agent can't turn on more
 *  tools, run a pushed build or keep developer mode on. */
export function agentMayPress(testId: string): boolean {
  return TEST_ID_RE.test(testId) && !/^developer-/i.test(testId) && testId !== 'settings-nav-developer';
}

/** Clicks the element with this data-testid, but only one a person could reach: on screen, on top
 *  (not behind a dialog), enabled, and not inside a part marked off limits to the agent.
 *  The id was checked against TEST_ID_RE (no quotes or backslashes), so JSON.stringify makes it a
 *  safe CSS string. */
export function pressScript(testId: string): string {
  if (!agentMayPress(testId)) throw new Error('Invalid testId');
  return `(() => {
  const el = document.querySelector('[data-testid=' + ${JSON.stringify(JSON.stringify(testId))} + ']');
  if (!el || el.closest('[data-agent-off-limits], [inert], [aria-hidden="true"]')) return false;
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
  const top = document.elementFromPoint(x, y);
  if (!top || (top !== el && !el.contains(top))) return false;
  el.click();
  return true;
})()`;
}

function withTimeout<T>(p: Promise<T>): Promise<T | null> {
  return Promise.race([p, new Promise<null>(r => setTimeout(() => r(null), SCRIPT_TIMEOUT_MS).unref?.())]);
}

/** Only the four fields, with the types the API promises. Anything else from the page is dropped. */
export function cleanState(raw: unknown): AgentState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
  const f = r['focused'] && typeof r['focused'] === 'object' ? r['focused'] as Record<string, unknown> : null;
  return {
    route: typeof r['route'] === 'string' ? r['route'].slice(0, 40) : null,
    focused: f ? { ...(typeof f['testId'] === 'string' ? { testId: f['testId'].slice(0, 80) } : {}), text: str(f['text'], 300) } : null,
    title: str(r['title'], 200),
    text: str(r['text'], TEXT_LIMIT),
  };
}

/** `held`: true while a game has the controller (the same gate the pad reader honours). */
export function createAgentUi(web: () => AgentWebContents | null, held: () => Promise<boolean> = async () => false): AgentUi {
  const live = (): AgentWebContents | null => { const w = web(); return w && !w.isDestroyed() ? w : null; };
  const isHeld = async (): Promise<boolean> => { try { return await held(); } catch { return false; } };
  return {
    async state() {
      const w = live();
      if (!w) return null;
      try { return cleanState(await withTimeout(w.executeJavaScript(STATE_SCRIPT))); } catch { return null; }
    },
    // The same channel the controller reader uses, so the app can't tell the agent from a pad.
    async input(intent: NavIntent) {
      const w = live();
      if (!w) return 'no-window';
      if (await isHeld()) return 'held';
      w.send('loadkit:gamepadIntent', intent);
      return 'ok';
    },
    navigate(route: AgentRoute) {
      const w = live();
      if (!w) return false;
      w.send('loadkit:agent:navigate', route);
      return true;
    },
    async press(testId: string) {
      const w = live();
      if (!w) return 'no-window';
      if (await isHeld()) return 'held';
      try { return (await withTimeout(w.executeJavaScript(pressScript(testId), true))) === true ? 'ok' : 'missing'; } catch { return 'missing'; }
    },
    async screenshot() {
      const w = live();
      if (!w) return null;
      try { const img = await withTimeout(w.capturePage()); return img ? img.toPNG() : null; } catch { return null; }
    },
  };
}
