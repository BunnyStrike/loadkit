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

/** Clicks the element with this data-testid, if one is on screen. The id was checked against
 *  TEST_ID_RE (no quotes or backslashes), so JSON.stringify makes it a safe CSS string. */
export function pressScript(testId: string): string {
  if (!TEST_ID_RE.test(testId)) throw new Error('Invalid testId');
  return `(() => { const el = document.querySelector('[data-testid=' + ${JSON.stringify(JSON.stringify(testId))} + ']'); if (!el) return false; el.click(); return true; })()`;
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

export function createAgentUi(web: () => AgentWebContents | null): AgentUi {
  const live = (): AgentWebContents | null => { const w = web(); return w && !w.isDestroyed() ? w : null; };
  return {
    async state() {
      const w = live();
      if (!w) return null;
      try { return cleanState(await withTimeout(w.executeJavaScript(STATE_SCRIPT))); } catch { return null; }
    },
    // The same channel the controller reader uses, so the app can't tell the agent from a pad.
    input(intent: NavIntent) {
      const w = live();
      if (!w) return false;
      w.send('loadkit:gamepadIntent', intent);
      return true;
    },
    navigate(route: AgentRoute) {
      const w = live();
      if (!w) return false;
      w.send('loadkit:agent:navigate', route);
      return true;
    },
    async press(testId: string) {
      const w = live();
      if (!w) return false;
      try { return (await withTimeout(w.executeJavaScript(pressScript(testId), true))) === true; } catch { return false; }
    },
    async screenshot() {
      const w = live();
      if (!w) return null;
      try { const img = await withTimeout(w.capturePage()); return img ? img.toPNG() : null; } catch { return null; }
    },
  };
}
