import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GameStateChip, gameStateTone } from './GameStateChip';

describe('gameStateTone', () => {
  it('maps each badge state to its tone', () => {
    expect(gameStateTone('installed')).toBe('success');
    expect(gameStateTone('removed-since-applied')).toBe('warn');
    expect(gameStateTone('partly-installed')).toBe('warn');
    expect(gameStateTone('waiting-first-launch')).toBe('info');
    expect(gameStateTone('finishing-fix')).toBe('info');
  });
});

describe('GameStateChip', () => {
  it('renders its label', () => {
    render(<GameStateChip state="installed">Installed</GameStateChip>);
    expect(screen.getByText('Installed')).toBeInTheDocument();
  });
});
