import type { ReactNode } from "react";

export type StatusTone = "success" | "accent" | "info" | "warn" | "danger" | "neutral";

// Literal class strings per tone so Tailwind's scanner sees every one.
const TONES: Record<StatusTone, { chip: string; dot: string }> = {
  success: {
    chip: "bg-[color:color-mix(in_srgb,var(--rig-great)_13%,transparent)] text-[color:var(--rig-great)]",
    dot: "bg-[color:var(--rig-great)]",
  },
  accent: {
    chip: "bg-[color:color-mix(in_srgb,var(--rig-accent)_13%,transparent)] text-[color:var(--rig-accent)]",
    dot: "bg-[color:var(--rig-accent)]",
  },
  info: {
    chip: "bg-[color:color-mix(in_srgb,var(--rig-info)_13%,transparent)] text-[color:var(--rig-info)]",
    dot: "bg-[color:var(--rig-info)]",
  },
  warn: {
    chip: "bg-[color:color-mix(in_srgb,var(--rig-warn)_13%,transparent)] text-[color:var(--rig-warn)]",
    dot: "bg-[color:var(--rig-warn)]",
  },
  danger: {
    chip: "bg-[color:color-mix(in_srgb,var(--rig-danger)_13%,transparent)] text-[color:var(--rig-danger)]",
    dot: "bg-[color:var(--rig-danger)]",
  },
  neutral: {
    chip: "bg-[color:var(--rig-chip)] text-[color:var(--rig-muted)]",
    dot: "bg-[color:var(--rig-muted)]",
  },
};

const BASE = "inline-flex items-center gap-[0.5em] h-[1.75em] px-[0.75em] rounded-full text-[0.78em] font-semibold";

export function StatusChip({ tone, children, className }: { tone: StatusTone; children: ReactNode; className?: string }) {
  const t = TONES[tone];
  return (
    <span className={`${BASE} ${t.chip}${className ? ` ${className}` : ""}`}>
      <span aria-hidden="true" className={`size-[0.45em] rounded-full ${t.dot}`} />
      {children}
    </span>
  );
}
