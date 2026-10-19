import type { ReactNode } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { Button } from '@novalite/rig-ui';
import type { ButtonSize, ButtonVariant } from '@novalite/rig-ui';
import { useFocusScroll } from '../lib/useFocusScroll';

/** The shared rig-ui Button with Norigin spatial-nav focus: D-pad reachable, Enter/A presses,
 *  and the `focus-ring` + `is-focused` glow. */
export function FocusButton({
  onPress, children, variant, size, testId, focusKey, disabled, type = 'button', scrollOnFocus, className,
}: {
  onPress: () => void; children: ReactNode; variant?: ButtonVariant; size?: ButtonSize;
  testId?: string; focusKey?: string; disabled?: boolean; type?: 'button' | 'submit';
  scrollOnFocus?: boolean; className?: string;
}) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({
    focusKey, onEnterPress: onPress, focusable: !disabled,
    onFocus: scrollOnFocus ? centerOnFocus : undefined,
  });
  // A submit button's click is the form's submit event, so it must not also fire onPress (mirrors Login's Btn).
  return (
    <Button ref={ref} type={type} variant={variant} size={size} disabled={disabled} data-testid={testId}
      onClick={type === 'submit' ? undefined : onPress}
      className={['focus-ring', 'tracking-wide', focused && 'is-focused', className].filter(Boolean).join(' ')}>
      {children}
    </Button>
  );
}
