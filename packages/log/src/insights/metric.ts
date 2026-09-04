export type MetricKind = "count" | "currency";

export interface MetricValue {
  key: string;
  label: string;
  value: number;
  deltaInWindow?: number;
  kind: MetricKind;
  currency?: string;
}

export function metric(
  key: string,
  label: string,
  value: number,
  opts: { deltaInWindow?: number; kind?: MetricKind; currency?: string } = {},
): MetricValue {
  return { key, label, value, kind: opts.kind ?? "count", ...opts };
}
