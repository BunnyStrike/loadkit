import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { VirtualKeyboard } from './VirtualKeyboard';

init({ debug: false });

describe('VirtualKeyboard', () => {
  it('appends a letter when a key is activated', () => {
    const onChange = vi.fn();
    render(<VirtualKeyboard value="" onChange={onChange} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'a' }));
    expect(onChange).toHaveBeenCalledWith('a');
  });
  it('backspaces the last character', () => {
    const onChange = vi.fn();
    render(<VirtualKeyboard value="ab" onChange={onChange} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Backspace' }));
    expect(onChange).toHaveBeenCalledWith('a');
  });
  it('closes on Done', () => {
    const onClose = vi.fn();
    render(<VirtualKeyboard value="a" onChange={() => {}} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
