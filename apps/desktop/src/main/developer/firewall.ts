import { SSH_PORT } from './sshd-config';

export type FirewallExec = (file: string, args: string[]) => Promise<{ stdout: string; stderr?: string }>;
export interface FirewallStatus { blocked: boolean; command?: string }

const FIREWALLD_FIX = (port: number): string => `sudo firewall-cmd --add-port=${port}/tcp`;
const UFW_FIX = (port: number): string => `sudo ufw allow ${port}/tcp`;

const outOf = (e: unknown): string => {
  const s = (e as { stdout?: unknown } | null)?.stdout;
  return typeof s === 'string' ? s : '';
};

/** READ-ONLY detection. Never changes the firewall; only ever runs `firewall-cmd --state`,
 *  `firewall-cmd --query-port=<port>/tcp` and `ufw status`. Anything unexpected (command missing,
 *  needs root, odd output) means "not blocked": we only warn when we are sure. `ufw status` needs
 *  root, so on most machines that branch can only report "not blocked". */
export async function detectFirewall(exec: FirewallExec, port: number = SSH_PORT): Promise<FirewallStatus> {
  try {
    const state = await exec('firewall-cmd', ['--state']);
    if (state.stdout.trim() === 'running') {
      let answer: string;
      try {
        answer = (await exec('firewall-cmd', [`--query-port=${port}/tcp`])).stdout;
      } catch (e) {
        answer = outOf(e); // `--query-port` exits 1 and prints "no" when the port is closed
      }
      return answer.trim() === 'no' ? { blocked: true, command: FIREWALLD_FIX(port) } : { blocked: false };
    }
  } catch { /* firewalld missing or not running: try ufw */ }
  try {
    const out = (await exec('ufw', ['status'])).stdout;
    if (/^Status:\s*active/mi.test(out)) {
      const hasRule = out.split('\n').some(l => new RegExp(`^${port}(/tcp)?\\s+ALLOW`, 'i').test(l.trim()));
      return hasRule ? { blocked: false } : { blocked: true, command: UFW_FIX(port) };
    }
  } catch { /* ufw missing or needs root */ }
  return { blocked: false };
}
