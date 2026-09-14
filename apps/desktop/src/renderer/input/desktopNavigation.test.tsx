import { initNavigation } from './navigation';
import { it, expect, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { InputBridge } from './InputBridge';
initNavigation();
function Controls({ activate }: { activate: () => void }) {
  const { ref } = useFocusable({ focusKey: 'controller-card', onEnterPress: activate });
  return <><button ref={ref}>Card</button><input aria-label="Text" /><button>Native button</button></>;
}
it('physical arrows and Enter remain native even when controller focus points elsewhere', async () => {
  const activate = vi.fn();
  const { getByRole } = render(<Controls activate={activate} />);
  await setFocus('controller-card');
  const input = getByRole('textbox'); input.focus();
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter']) {
    const event = new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true });
    fireEvent(input, event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(activate).not.toHaveBeenCalled();
  const button = getByRole('button', { name: 'Native button' }); button.focus();
  fireEvent.keyDown(button, { key: 'Enter', code: 'Enter' });
  expect(activate).not.toHaveBeenCalled();
});
it('controller confirm still activates the spatially focused card', async () => {
  const activate = vi.fn(); render(<Controls activate={activate} />);
  await setFocus('controller-card');
  const bridge = new InputBridge(window);
  bridge.handleIntent('confirm');
  await waitFor(() => expect(activate).toHaveBeenCalledOnce());
  bridge.dispose();
});
