import { z } from 'zod';
const text = z.string().trim().min(1);
const schema = z.object({
  store: z.enum(['steam', 'gog', 'epic', 'battlenet']),
  result: z.enum(['native', 'rosetta', 'runner', 'not-working', 'not-tested']),
  evidence: z.enum(['reported', 'verified']),
  chip: text, macosVersion: text, gameVersion: text, checkedOn: text,
  sourceUrl: text.url().refine(value => /^https?:\/\//.test(value)), notes: text,
  runner: text.optional(), recipeSlug: text.optional(),
}).refine(value => value.result !== 'runner' || !!value.runner);
export type AppleSiliconRecord = z.infer<typeof schema>;
export function appleSiliconRecords(value: unknown, store: string): AppleSiliconRecord[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    const parsed = schema.safeParse(item);
    if (!parsed.success || parsed.data.store !== store) return [];
    const date = Date.parse(parsed.data.checkedOn);
    return Number.isFinite(date) && date <= Date.now() ? [parsed.data] : [];
  });
}
export function recentAppleSilicon(record: AppleSiliconRecord, now = Date.now()): boolean {
  const age = now - Date.parse(record.checkedOn);
  return age >= 0 && age <= 180 * 86400000;
}
export function worksOnAppleSilicon(value: unknown, store: string, evidence: 'verified' | 'reported'): boolean {
  const records = appleSiliconRecords(value, store).filter(record => recentAppleSilicon(record));
  // Conflicting recent results need review, not a blanket works badge.
  if (records.some(record => record.result === 'not-working')) return false;
  return records.some(record => record.evidence === evidence && ['native', 'rosetta', 'runner'].includes(record.result));
}
