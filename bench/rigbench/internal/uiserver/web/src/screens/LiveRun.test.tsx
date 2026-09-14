import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { LiveRun } from './LiveRun';

class FakeEventSource {
  static last: FakeEventSource | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) { FakeEventSource.last = this; }
  close() { this.closed = true; }
  emit(status: unknown) { this.onmessage?.({ data: JSON.stringify(status) }); }
  // Delivers a raw string straight to onmessage, bypassing JSON.stringify -
  // the only way to reproduce a genuinely malformed (not merely wrong-shape)
  // frame the way a truncated server write would.
  emitRaw(data: string) { this.onmessage?.({ data }); }
  // Simulates a dropped connection. Per the EventSource spec this does NOT
  // close the object - the browser auto-reconnects on the same instance and
  // keeps delivering frames, which is exactly what these tests need to
  // reproduce: a real drop that resolves itself.
  triggerError() { this.onerror?.(); }
}

beforeEach(() => { vi.stubGlobal('EventSource', FakeEventSource); });

const frame = (over: Record<string, unknown> = {}) => ({
  run_id: 'r1', phase: 'capture_window', terminal: false, ok: false,
  events: [{ at: '2026-08-04T10:00:00Z', kind: 'pass_started', detail: 'pass 1' }],
  ...over,
});

describe('LiveRun', () => {
  it('closes the stream on a terminal frame', async () => {
    render(<LiveRun runID="r1" />);
    const es = FakeEventSource.last!;
    es.emit(frame());
    expect(es.closed).toBe(false);
    es.emit(frame({ phase: 'done', terminal: true, ok: true }));
    // Not closing costs another ssh+cat on the device under test every ~3s,
    // forever, for a run that already finished.
    await waitFor(() => expect(es.closed).toBe(true));
  });

  it('does not duplicate events across frames', async () => {
    render(<LiveRun runID="r1" />);
    const es = FakeEventSource.last!;
    const two = [
      { at: 't1', kind: 'pass_started', detail: 'pass 1' },
      { at: 't2', kind: 'bundle_sealed', detail: 'abc123def456' },
    ];
    es.emit(frame({ events: [two[0]] }));
    es.emit(frame({ events: two }));   // cumulative: carries BOTH
    await waitFor(() => {
      expect(screen.getAllByTestId('event-row')).toHaveLength(2);
    });
  });

  it('clears a stale connection error once the stream recovers', async () => {
    render(<LiveRun runID="r1" />);
    const es = FakeEventSource.last!;

    es.emit(frame());
    await waitFor(() => expect(screen.getAllByTestId('event-row')).toHaveLength(1));

    // A transient drop: per spec the browser keeps the same EventSource and
    // retries - it does NOT mean the run is lost.
    es.triggerError();
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('lost contact with the run stream'));

    // The retry succeeds and another good frame arrives on the same object.
    es.emit(frame({ events: [{ at: 't2', kind: 'pass_finished' }] }));

    // A console parked on "lost contact" forever - despite good frames still
    // arriving underneath - blanks the operator's view for the rest of a
    // long run over one Wi-Fi blip. The timeline must reappear.
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText('pass_finished')).toBeInTheDocument();
    });
  });

  it('closes the stream and shows an error on a malformed (not just wrong-shape) frame', async () => {
    render(<LiveRun runID="r1" />);
    const es = FakeEventSource.last!;

    // Not valid JSON at all - JSON.parse throws here, distinct from the
    // "well-formed JSON, wrong shape" case the zod-parse test above covers.
    es.emitRaw('{not json');

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      // If this were the terminal frame and the stream stayed open, the
      // browser would reconnect every ~3s and the server would open another
      // ssh + cat on the device under test, forever, for a run that already
      // finished. Closing on a parse failure is not optional.
      expect(es.closed).toBe(true);
    });
  });
});
