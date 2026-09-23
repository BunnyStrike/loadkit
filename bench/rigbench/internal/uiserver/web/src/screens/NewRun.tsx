import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../api/client';
import { GameSummary, LaunchResponse } from '../api/schemas';
import { ErrorState } from '../components/States';

/**
 * The launch button is deliberately NOT pre-gated on session mode. The server
 * refuses a wrong-mode run with a 409 whose message names the failing check,
 * and rendering that is both sufficient and safer: duplicating
 * gamerunSessionGate here would let the console and the CLI disagree about
 * when a run is allowed, which the spec forbids. The gate lives in one place.
 */
export function NewRun({ onLaunched }: { onLaunched?: (runID: string) => void }) {
  const [games, setGames] = useState<GameSummary[]>([]);
  const [form, setForm] = useState({ device: '', game: '', ladder: '' });
  const [error, setError] = useState<string | null>(null);
  const [launched, setLaunched] = useState<string | null>(null);

  useEffect(() => {
    apiGet('/api/games', GameSummary.array())
      .then((g) => { setGames(g); setForm((f) => ({ ...f, game: g[0]?.id ?? '' })); })
      .catch((e) => setError(e.message));
  }, []);

  const launch = async () => {
    setError(null);
    try {
      const res = await apiPost('/api/runs', form, LaunchResponse);
      setLaunched(res.run_id);
      onLaunched?.(res.run_id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="space-y-3">
      <label className="block text-sm">device
        <input aria-label="device" value={form.device}
          onChange={(e) => setForm({ ...form, device: e.target.value })}
          className="ml-2 rounded border border-line bg-surface px-2 py-1" />
      </label>
      <label className="block text-sm">game
        <select aria-label="game" value={form.game}
          onChange={(e) => setForm({ ...form, game: e.target.value })}
          className="ml-2 rounded border border-line bg-surface px-2 py-1">
          {games.map((g) => <option key={g.id} value={g.id}>{g.id} ({g.kind})</option>)}
        </select>
      </label>
      <label className="block text-sm">ladder
        <input aria-label="ladder" value={form.ladder}
          onChange={(e) => setForm({ ...form, ladder: e.target.value })}
          className="ml-2 rounded border border-line bg-surface px-2 py-1" />
      </label>

      <button onClick={launch} className="rounded-md bg-accent px-4 py-1.5 text-sm font-semibold text-accent-ink hover:brightness-110">Launch</button>

      {error && <ErrorState message={error} />}
      {launched && (
        <div className="text-sm">
          Launched <code>{launched}</code> — follow it on <a href={`#live/${encodeURIComponent(launched)}`} className="underline">Live Run</a>.
        </div>
      )}
    </div>
  );
}
