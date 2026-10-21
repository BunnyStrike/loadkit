import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { FocusButton } from './FocusButton';
import { FilterSelect } from './FilterSelect';

init({ debug: false, visualDebug: false });

const options = [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }];

describe('FilterSelect', () => {
  it('Enter opens options; Enter on one picks it and returns focus to the trigger', async () => {
    const onChange = vi.fn();
    render(<FilterSelect label="Store" value="a" options={options} onChange={onChange} focusKey="fs-t" />);
    const trigger = screen.getByRole('button', { name: /Store/ });
    expect(trigger.textContent).toContain('Alpha');
    setFocus('fs-t');
    await waitFor(() => expect(trigger.className).toContain('is-focused'));
    fireEvent.keyDown(window, { key: 'Enter' });
    const beta = await screen.findByRole('button', { name: 'Beta' });
    setFocus('fs-t::opt::b');
    await waitFor(() => expect(beta.className).toContain('is-focused'));
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('button', { name: 'Beta' })).toBeNull();
    await waitFor(() => expect(trigger.className).toContain('is-focused'));
  });

  it('opens focused on the current option and Escape closes back to the trigger', async () => {
    render(<FilterSelect label="Store" value="b" options={options} onChange={vi.fn()} focusKey="fs-e" />);
    setFocus('fs-e');
    const trigger = screen.getByRole('button', { name: /Store/ });
    await waitFor(() => expect(trigger.className).toContain('is-focused'));
    fireEvent.keyDown(window, { key: 'Enter' });
    const beta = await screen.findByRole('button', { name: 'Beta' });
    await waitFor(() => expect(beta.className).toContain('is-focused'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Beta' })).toBeNull();
    await waitFor(() => expect(trigger.className).toContain('is-focused'));
  });

  it('closes when focus leaves the open list', async () => {
    render(<><FilterSelect label="Store" value="a" options={options} onChange={vi.fn()} focusKey="fs-l" />
      <FocusButton focusKey="fs-other" onPress={() => {}}>Elsewhere</FocusButton></>);
    setFocus('fs-l');
    await waitFor(() => expect(screen.getByRole('button', { name: /Store/ }).className).toContain('is-focused'));
    fireEvent.keyDown(window, { key: 'Enter' });
    const alpha = await screen.findByRole('button', { name: 'Alpha' });
    await waitFor(() => expect(alpha.className).toContain('is-focused'));
    act(() => { setFocus('fs-other'); });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(screen.getByRole('button', { name: 'Elsewhere' }).className).toContain('is-focused');
  });
});
