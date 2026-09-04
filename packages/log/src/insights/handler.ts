import { timingSafeEqual } from "node:crypto";
import type { BusinessMetrics, InsightsSnapshot } from "./types";

export interface InsightsHandlerOpts {
  app: string;
  token: string | undefined;
  provider: () => Promise<BusinessMetrics>;
}

function tokenMatches(header: string | null, token: string): boolean {
  if (!header) return false;
  const presented = header.startsWith("Bearer ") ? header.slice(7) : header;
  const a = Buffer.from(presented);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createInsightsHandler(opts: InsightsHandlerOpts): (request: Request) => Promise<Response> {
  const { app, token, provider } = opts;
  return async (request: Request): Promise<Response> => {
    if (!token) {
      return Response.json({ error: "insights not configured" }, { status: 503 });
    }
    if (!tokenMatches(request.headers.get("authorization"), token)) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    try {
      const business = await provider();
      const snapshot: InsightsSnapshot = {
        app,
        generatedAt: new Date().toISOString(),
        business,
      };
      return Response.json(snapshot);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return Response.json({ error: message }, { status: 500 });
    }
  };
}
