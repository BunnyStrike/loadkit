import type { MetricValue } from "./metric";

export type InsightsWindow = "30d";

export interface BusinessMetrics {
  window: InsightsWindow;
  metrics: MetricValue[];
}

export interface InsightsSnapshot {
  app: string;
  generatedAt: string; // ISO 8601
  business: BusinessMetrics;
}

export function isInsightsSnapshot(x: unknown): x is InsightsSnapshot {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  if (typeof o.app !== "string") return false;
  if (typeof o.generatedAt !== "string") return false;
  const b = o.business as Record<string, unknown> | undefined;
  if (typeof b !== "object" || b === null) return false;
  if (b.window !== "30d") return false;
  if (!Array.isArray((b as { metrics?: unknown }).metrics)) return false;
  return true;
}
