import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NewRun } from './NewRun';
import games from '../api/fixtures/games.json';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string, _init?: RequestInit) => {
    if (String(url).startsWith('/api/games')) {
      return new Response(JSON.stringify(games), { status: 200 });
    }
    // The server refuses a wrong-session run with 409 and an actionable message.
    return new Response(
      JSON.stringify({ error: 'metro-exodus requires a desktop session, but the box is in game mode. Switch the Steam Machine\'s session mode and retry.' }),
      { status: 409 },
    );
  }));
});

describe('NewRun', () => {
  it('renders a session refusal as a state, not a stack trace', async () => {
    render(<NewRun />);
    await screen.findByLabelText('game');
    await userEvent.type(screen.getByLabelText('device'), 'steammachine');
    await userEvent.type(screen.getByLabelText('ladder'), 'plans/alien-1440p.yaml');
    await userEvent.click(screen.getByRole('button', { name: /launch/i }));

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Switch the Steam Machine');
      // The raw status code and any stack-ish noise must not be what the
      // operator reads - the server's sentence is the actionable part.
      expect(alert.textContent).not.toMatch(/409|Error:/);
    });
  });

  it('sends Content-Type: application/json, which the server requires', async () => {
    const spy = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(games), { status: 200 }));
    vi.stubGlobal('fetch', spy);
    render(<NewRun />);
    await screen.findByLabelText('game');
    await userEvent.type(screen.getByLabelText('device'), 'd');
    await userEvent.type(screen.getByLabelText('ladder'), 'l');
    await userEvent.click(screen.getByRole('button', { name: /launch/i }));
    await waitFor(() => {
      const post = spy.mock.calls.find((c) => (c[1] as RequestInit)?.method === 'POST');
      expect((post![1] as RequestInit).headers).toMatchObject({ 'Content-Type': 'application/json' });
    });
  });
});
