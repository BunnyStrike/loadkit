import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Detail } from './Detail';

init({ debug: false });
const entry = { id: 'netflix', name: 'Netflix', url: 'x', coverUrl: 'c', category: 'Entertainment' };

describe('Detail', () => {
  it('shows the entry and disables the action buttons', () => {
    render(<Detail entry={entry} onBack={() => {}} />);
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add to Steam' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Install' })).toHaveProperty('disabled', true);
  });
  it('calls onBack from the Back button', () => {
    const onBack = vi.fn();
    render(<Detail entry={entry} onBack={onBack} />);
    screen.getByRole('button', { name: 'Back' }).click();
    expect(onBack).toHaveBeenCalledOnce();
  });
});
