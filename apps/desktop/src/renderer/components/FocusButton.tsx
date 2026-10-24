import type { ReactNode } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { Button } from '@novalite/rig-ui';
import type { ButtonSize, ButtonVariant } from '@novalite/rig-ui';
import { useFocusScroll } from '../lib/useFocusScroll';
import { useHoverFocus } from '../lib/useHoverFocus';

/** The shared rig-ui Button with Norigin spatial-nav focus: D-pad reachable, Enter/A presses,
 *  and the `focus-ring` + `is-focused` glow. */
export function FocusButton({
  onPress, children, variant, size, testId, focusKey, disabled, type = 'button', scrollOnFocus, className, ariaLabel, pressed, selected, expanded, current, ariaDisabled, hoverFocus, onArrowPress,
}: {
  onPress: () => void; children: ReactNode; variant?: ButtonVariant; size?: ButtonSize;
  testId?: string; focusKey?: string; disabled?: boolean; type?: 'button' | 'submit';
  scrollOnFocus?: boolean; className?: string;
  /** Accessibility state for buttons that are toggles / disclosures / icon-labelled. */
  ariaLabel?: string; pressed?: boolean; selected?: boolean; expanded?: boolean;
  /** `aria-current="page"`: the active one of a set of links/tabs. */
  current?: boolean;
  /** Marks the button inert for assistive tech while leaving it focusable (a busy action that must not drop D-pad focus). */
  ariaDisabled?: boolean;
  /** Mouse hover moves the controller's return target under the pointer (see useHoverFocus). */
  hoverFocus?: boolean;
  /** Per-direction override of spatial navigation: return false to keep the default move from happening. */
  onArrowPress?: (direction: string) => boolean;
}) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused, focusKey: resolvedKey } = useFocusable({
    focusKey, onEnterPress: onPress, focusable: !disabled, onArrowPress,
    onFocus: scrollOnFocus ? centerOnFocus : undefined,
  });
  const onHover = useHoverFocus(resolvedKey);
  // A submit button's click is the form's submit event, so it must not also fire onPress (mirrors Login's Btn).
  return (
    <Button ref={ref} type={type} variant={variant} size={size} disabled={disabled} data-testid={testId}
      data-focusable="true" data-focus-key={resolvedKey} aria-label={ariaLabel} aria-pressed={pressed} data-selected={selected || undefined}
      aria-expanded={expanded} aria-current={current ? 'page' : undefined} aria-disabled={ariaDisabled} onMouseEnter={hoverFocus ? onHover : undefined}
      onClick={type === 'submit' ? undefined : onPress}
      className={['focus-ring', 'tracking-wide', focused && 'is-focused', className].filter(Boolean).join(' ')}>
      {children}
    </Button>
  );
}
