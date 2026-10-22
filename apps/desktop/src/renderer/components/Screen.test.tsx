import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { createRef } from 'react';
import { Screen } from './Screen';

describe('Screen', () => {
  it('centres and caps a reading-width screen', () => {
    const { container } = render(<Screen width="reading">body</Screen>);
    const root = container.firstElementChild!;
    expect(root.className).toContain('mx-auto');
    expect(root.className).toContain('max-w-3xl');
    expect(root.className).toContain('px-shell');
  });

  it('centres and caps a narrow screen', () => {
    const { container } = render(<Screen width="narrow">body</Screen>);
    const root = container.firstElementChild!;
    expect(root.className).toContain('mx-auto');
    expect(root.className).toContain('max-w-sm');
  });

  // The regression this component exists to prevent: six roots across four screens each
  // reached for max-w-* and forgot mx-auto, so every one rendered pinned to the left edge.
  it('never caps width without also centring', () => {
    for (const width of ['bleed', 'reading', 'narrow', 'sheet'] as const) {
      const { container } = render(<Screen width={width}>body</Screen>);
      const cls = container.firstElementChild!.className;
      if (/max-w-/.test(cls)) expect(cls).toContain('mx-auto');
    }
  });

  // Library, Games and Detail are edge-to-edge: Shelf applies its own px-shell inside the
  // scroll track and pairs it with an edge-fade mask sized to --pad-shell, and Detail paints
  // an absolute inset-0 backdrop. A max-width wrapper would break both.
  it('applies neither a max-width nor horizontal padding when bleed', () => {
    const { container } = render(<Screen width="bleed">body</Screen>);
    const cls = container.firstElementChild!.className;
    expect(cls).not.toContain('max-w-');
    expect(cls).not.toContain('mx-auto');
    expect(cls).not.toContain('px-shell');
  });

  it('vertically centres when asked, and does not by default', () => {
    const { container: centred } = render(<Screen align="center">body</Screen>);
    expect(centred.firstElementChild!.className).toContain('justify-center');

    const { container: top } = render(<Screen>body</Screen>);
    expect(top.firstElementChild!.className).not.toContain('justify-center');
  });

  it('always carries the shell and entrance classes', () => {
    for (const width of ['bleed', 'reading', 'narrow', 'sheet'] as const) {
      const { container } = render(<Screen width={width}>body</Screen>);
      const cls = container.firstElementChild!.className;
      expect(cls).toContain('app-shell');
      expect(cls).toContain('screen-in');
    }
  });

  // Every screen registers its root with Norigin via a ref, so the primitive must pass one
  // through or migrating a screen onto it would silently drop the focusable root.
  it('forwards a ref to its root element', () => {
    const ref = createRef<HTMLDivElement>();
    const { container } = render(<Screen ref={ref}>body</Screen>);
    expect(ref.current).toBe(container.firstElementChild);
  });

  it('appends caller classes without dropping its own', () => {
    const { container } = render(<Screen className="text-muted">body</Screen>);
    const cls = container.firstElementChild!.className;
    expect(cls).toContain('text-muted');
    expect(cls).toContain('app-shell');
  });
});
