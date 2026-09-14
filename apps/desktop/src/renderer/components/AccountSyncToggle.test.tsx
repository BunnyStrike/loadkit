import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { expect, it, vi } from 'vitest';
import { AccountSyncToggle } from './AccountSyncToggle';
init({ debug: false });
it('renders enabled defaults and changes only the selected store without disconnecting', async () => {
  const set = vi.fn(async () => ({ steam: true, gog: false }));
  Object.defineProperty(window, 'loadkit', {
    configurable: true,
    value: {
      accountSync: { get: async () => ({ steam: true, gog: true }), set },
    },
  });
  const changed = vi.fn();
  render(<AccountSyncToggle store="gog" onChange={changed} />);
  const control = screen.getByRole('switch', { name: 'Sync GOG library' });
  await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'true'));
  fireEvent.click(control);
  await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'false'));
  expect(set).toHaveBeenCalledWith('gog', false);
  expect(screen.getByText(/paused on all your devices/)).toBeInTheDocument();
});
it('keeps the confirmed state if saving fails and prevents duplicate writes', async () => {
  let reject!: (e: Error) => void;
  const set = vi.fn(
    () =>
      new Promise<never>((_, r) => {
        reject = r;
      }),
  );
  Object.defineProperty(window, 'loadkit', {
    configurable: true,
    value: {
      accountSync: { get: async () => ({ steam: true, gog: true }), set },
    },
  });
  render(<AccountSyncToggle store="steam" onChange={vi.fn()} />);
  const control = screen.getByRole('switch');
  await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'true'));
  fireEvent.click(control);
  fireEvent.click(control);
  expect(set).toHaveBeenCalledOnce();
  reject(new Error('offline'));
  await screen.findByRole('alert');
  expect(control).toHaveAttribute('aria-checked', 'true');
});
