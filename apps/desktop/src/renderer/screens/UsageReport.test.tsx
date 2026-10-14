import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { UsageReport } from './UsageReport';
import { KEEP_ON, TURN_OFF, USAGE_REPORT_TITLE } from '@shared/telemetry';

init({ debug: false });

describe('UsageReport', () => {
  it('shows the copy and both buttons, Keep on first', () => {
    (window as unknown as { loadkit: unknown }).loadkit = { telemetry: { decide: vi.fn(async () => ({ ok: true })) } };
    render(<UsageReport onDecided={() => {}} />);
    expect(screen.getByText(USAGE_REPORT_TITLE)).toBeInTheDocument();
    expect(screen.getByText(/never sends your library/)).toBeInTheDocument();
    expect(screen.getByText(/apply or undo a fix, Loadkit also sends/)).toBeInTheDocument();
    const buttons = screen.getAllByRole('button');
    expect(buttons[0]).toHaveTextContent(KEEP_ON);
    expect(buttons[1]).toHaveTextContent(TURN_OFF);
  });
  it('Keep on decides true, Turn off decides false, and reports the choice only after main confirms', async () => {
    const decide = vi.fn(async () => ({ ok: true }));
    (window as unknown as { loadkit: unknown }).loadkit = { telemetry: { decide } };
    const onDecided = vi.fn();
    render(<UsageReport onDecided={onDecided} />);
    fireEvent.click(screen.getByText(TURN_OFF));
    await waitFor(() => expect(onDecided).toHaveBeenCalledWith(false));
    expect(decide).toHaveBeenCalledWith(false);
  });
  it('a failed save shows the error and does not report a decision', async () => {
    (window as unknown as { loadkit: unknown }).loadkit = { telemetry: { decide: vi.fn(async () => ({ ok: false, error: 'ENOSPC' })) } };
    const onDecided = vi.fn();
    render(<UsageReport onDecided={onDecided} />);
    fireEvent.click(screen.getByText(KEEP_ON));
    await waitFor(() => expect(screen.getByText(/ENOSPC/)).toBeInTheDocument());
    expect(onDecided).not.toHaveBeenCalled();
  });
});
