import { forwardRef, type ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "lg";

// Class strings are literal so Tailwind's scanner (theme.css `@source "./"`) can see them.
// Per-app type hooks: an app sets --rig-button-font / --rig-button-case to give its buttons its
// own voice; the defaults inherit the surrounding text and leave case alone.
const BASE =
  "inline-flex items-center justify-center gap-2 rounded-[10px] font-semibold font-[family-name:var(--rig-button-font,inherit)] [text-transform:var(--rig-button-case,none)] border transition-colors disabled:opacity-50 disabled:cursor-not-allowed";

const SIZES: Record<ButtonSize, string> = {
  md: "px-5 py-2.5 text-[0.82em]",
  lg: "min-h-11 px-5 text-[0.95em]",
};

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "border-transparent bg-[color:var(--rig-accent)] text-[color:var(--rig-accent-ink)] enabled:hover:brightness-110",
  secondary:
    "border-transparent bg-[color:var(--rig-chip)] text-[color:var(--rig-fg)] enabled:hover:brightness-110",
  ghost:
    "bg-transparent text-[color:var(--rig-fg-2)] border border-[color:var(--rig-line)] hover:text-[color:var(--rig-fg)]",
  danger:
    "border-transparent bg-[color:color-mix(in_srgb,var(--rig-danger)_14%,transparent)] text-[color:var(--rig-danger)] enabled:hover:brightness-110",
};

export function buttonClasses(opts: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
}): string {
  const { variant = "secondary", size = "md", className } = opts;
  const base = `${BASE} ${SIZES[size]} ${VARIANTS[variant]}`;
  return className ? `${base} ${className}` : base;
}

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize }
>(function Button({ variant, size, className, type = "button", ...rest }, ref) {
  return <button ref={ref} type={type} className={buttonClasses({ variant, size, className })} {...rest} />;
});
Button.displayName = "Button";
