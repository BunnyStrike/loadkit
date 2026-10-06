import { z } from 'zod';

/**
 * Every numeric result carries its evidence. This is the project's core rule
 * ("no number without a bundle hash") expressed in the schema: bundleHash and
 * captureSource are REQUIRED, so a response that omitted them would fail to
 * parse rather than render an unevidenced figure.
 */
export const RunSummary = z.object({
  run_id: z.string(),
  device_id: z.string(),
  platform_id: z.string(),
  workload: z.string(),
  pass: z.number().int(),
  bundle_hash: z.string().min(1),
  capture_source: z.string(),
  fps_avg: z.number(),
  fps_1pct_low: z.number(),
  frame_cap_hz: z.number().optional(),
  // true when the capture source only reported a run-level average: fps_avg
  // is real, fps_1pct_low is zero-filled rather than measured. OPTIONAL so a
  // server from before the field existed still parses; a missing flag means
  // "unknown", never "measured" (see lowCell in screens/Results.tsx).
  aggregate: z.boolean().optional(),
});
export type RunSummary = z.infer<typeof RunSummary>;

export const Device = z.object({
  alias: z.string(),
  host: z.string(),
  user: z.string(),
  device_id: z.string(),
  platform_id: z.string(),
  cpu: z.string(),
  board: z.string(),
  os: z.string(),
  session: z.string(),
});
export type Device = z.infer<typeof Device>;

export const GameSummary = z.object({
  id: z.string(),
  appid: z.string(),
  kind: z.string(),
  requires_session: z.string(),
  passes: z.number().int(),
});
export type GameSummary = z.infer<typeof GameSummary>;

/** One transition in a run. `detail` carries the bundle hash on bundle_sealed. */
export const RunEvent = z.object({
  at: z.string(),
  kind: z.string(),
  detail: z.string().optional(),
});

/**
 * The status snapshot. events[] is CUMULATIVE - every frame carries the whole
 * history - so a client that misses a frame recovers everything from the next.
 */
export const RunStatus = z.object({
  run_id: z.string(),
  phase: z.string(),
  terminal: z.boolean(),
  ok: z.boolean(),
  error: z.string().optional(),
  events: z.array(RunEvent),
});
export type RunStatus = z.infer<typeof RunStatus>;

export const LaunchResponse = z.object({
  run_id: z.string(),
  events_path: z.string(),
});
export type LaunchResponse = z.infer<typeof LaunchResponse>;

/**
 * One pass kept OUT of an aggregate by quarantine, mirroring
 * `score.ExcludedPass` and `profile.schema.json`'s `excluded` items.
 *
 * All three fields are plain strings with no `.min(1)`, matching the
 * published schema, which does not constrain their length either. Anything
 * rendering them therefore has to cope with an empty one rather than assume
 * it away: `quarantine.parseEntry` refuses an entry with a blank reason, but
 * that is a guarantee of the loader, not of this wire contract.
 */
export const ExcludedPass = z.object({
  bundle_hash: z.string(),
  reason: z.string(),
  source: z.string(),
});
export type ExcludedPass = z.infer<typeof ExcludedPass>;

/**
 * One workload's result folded across N passes, mirroring `score.Aggregate`
 * (`internal/score/aggregate.go`) and `schema/v1/profile.schema.json`'s
 * `aggregates.additionalProperties` field-for-field.
 *
 * This used to be `z.unknown()`, and that was not a shortcut - it was a
 * provenance hole. `bundle_hashes` is the ONLY thing tying a rig index back to
 * sealed evidence, and a schema that types the aggregate as `unknown` makes
 * the Score screen structurally unable to render it without an `as any` cast.
 * The field is therefore REQUIRED here, exactly as `bundle_hash` is on
 * RunSummary: a response that dropped it entirely fails to parse rather than
 * reaching a screen.
 *
 * It is NOT required to be non-empty, and that relaxation is deliberate.
 * profile.schema.json declares `minItems: 0` and score.Aggregate_ emits `[]`
 * for a workload whose every pass was quarantined - a legitimate,
 * schema-valid document the console has to be able to display. A `.min(1)`
 * here rejected the WHOLE envelope in that case (zod parses the envelope as
 * one unit), so quarantining every pass of one workload blanked the Score
 * screen for every other workload too - failing toward "no screen at all"
 * rather than toward "no number", and hiding the two clean workloads' numbers
 * along with it. What an empty list means is decided by the aggregate's own
 * `valid` flag, which Aggregate_ sets false whenever it excluded everything,
 * so the "no number without its bundle hash" rule is enforced at the point
 * the figure is presented instead: Score.tsx refuses to render a score
 * containing an aggregate that claims `valid: true` while carrying no hashes.
 *
 * `excluded` is carried because the exclusion of a pass must never be silent.
 * It is the only thing that accounts for the difference between the passes an
 * operator captured and the passes `n_passes` counts - `bundle_hashes` lists
 * what contributed, and a quarantined pass leaves no trace in it at all.
 * `score`'s JSON already carried it; this console did not declare it, and a
 * non-strict zod object drops what it does not declare, so the one surface a
 * human actually reads was the one surface that showed a reduced pass count
 * with nothing to explain it.
 *
 * `valid` / `invalid_reason` / `raster_unusable` are carried for the same
 * reason: `score.ComputeAxes` silently skips an aggregate that is invalid on
 * either side, and `raster_unusable` excludes its FPSAvg from the Raster axis,
 * so a workload can appear in `aggregates` and still have contributed nothing
 * to the number above it. Only the UI can tell the operator that.
 *
 * `multi_regime` is declared because a client can now receive it.
 * profile.schema.json lists the field, and `handleScore` validates the
 * marshaled profile against exactly that schema before serving it (see
 * runs.go), so a profile carrying `multi_regime` passes validation and is
 * served. This comment previously said the opposite - that the schema did not
 * list it and handleScore therefore refused it - and left the field
 * undeclared on that basis. A zod object is non-strict, so an undeclared
 * field is dropped silently rather than flagged: a multi-regime capture
 * reached the screen and rendered as an ordinary one.
 *
 * What the flag means is score.Aggregate's business: at least one
 * contributing pass had a multi-regime frametime distribution. Unlike
 * `raster_unusable` it gates nothing - ComputeAxes does not read it, so the
 * workload's FPSAvg still feeds the Raster axis and the rig index above it.
 * That is precisely why it has to be visible here. Nothing else in this
 * response says the number was folded from a capture whose frametimes came
 * from more than one regime, and score.Aggregate's own comment leaves the
 * keep-or-discard decision to the operator - who cannot make it without
 * being told.
 */
export const Aggregate = z.object({
  workload: z.string(),
  n_passes: z.number().int(),
  fps_avg: z.number(),
  fps_1pct_low: z.number(),
  pacing_ms: z.number(),
  native_score: z.number().optional(),
  native_score_unit: z.string().optional(),
  spread_pct: z.number(),
  // .min(0) mirrors profile.schema.json's minItems: 0 field-for-field, and is
  // spelled out rather than left implicit so the next reader can see the
  // published contract was consulted, not just forgotten.
  bundle_hashes: z.array(z.string().min(1)).min(0),
  // Optional: Go tags it `omitempty`, so an aggregate that excluded nothing
  // omits the key entirely rather than sending [].
  excluded: z.array(ExcludedPass).optional(),
  valid: z.boolean(),
  invalid_reason: z.string().optional(),
  // Optional because Go tags both `omitempty`: absent means "not capped" /
  // "usable", which is the common case and must not be confused with false.
  raster_unusable: z.boolean().optional(),
  frame_cap_hz: z.number().optional(),
  // Optional for the same reason as raster_unusable: Go tags it `omitempty`,
  // so absent means "no pass reported a regime split", not false-as-a-value.
  multi_regime: z.boolean().optional(),
});
export type Aggregate = z.infer<typeof Aggregate>;

/**
 * The score response is an ENVELOPE: the profile document is nested rather
 * than flattened, because profile.schema.json sets additionalProperties:false
 * and a sibling `workloads` key at the top level would make the document fail
 * its own published contract.
 */
export const ScoreEnvelope = z.object({
  profile: z.object({
    device_id: z.string(),
    platform_id: z.string(),
    baseline_device_id: z.string(),
    baseline_platform_id: z.string(),
    rig_index: z.number(),
    score_model: z.string(),
    axes: z.object({
      raster: z.number(),
      pacing: z.number(),
      efficiency: z.number(),
    }),
    aggregates: z.record(z.string(), Aggregate),
    power_source: z.string(),
  }),
  // `workloads` is the REQUESTED set, echoed verbatim from the plan file (see
  // scoreResponse in internal/uiserver/runs.go). It is NOT the set that was
  // scored: profile.Build only creates an aggregate when the store actually
  // held passes for that workload, so a requested workload can be absent from
  // `profile.aggregates` entirely. Anything rendering this list must say
  // "requested", never "scored" - see screens/Score.tsx.
  workloads: z.array(z.string()),
});
export type ScoreEnvelope = z.infer<typeof ScoreEnvelope>;

/** Every non-2xx response from this API is `{"error": "..."}`. */
export const ApiError = z.object({ error: z.string() });

/**
 * /api/score answers 409 when a workload's runs split into more than one
 * comparable population and the request did not say which one it means (see
 * store.AmbiguousPopulationError, internal/store/store.go). It is NOT a
 * second wire shape: the body is still the ordinary `{"error": "..."}`
 * envelope `ApiError` above already types - handleScore writes
 * `amb.Error()` through the same `writeError` helper every other refusal in
 * this package uses (internal/uiserver/runs.go). What is special is that the
 * text inside it is not free-form prose: describePopulation
 * (internal/store/store.go) builds one intro line naming the workload, then
 * one line per candidate population, each prefixed with two literal spaces
 * ("\n  " + describePopulation(p)) - so a screen that wants to show the
 * candidates as discrete, individually addressable list items, rather than
 * lines embedded in one block of text, can split them back out.
 *
 * This function is the one place that "\n  " convention is decoded, so a
 * screen never has to duplicate that knowledge and silently drift from it if
 * the Go side ever reformats the message. It returns null for any string
 * that is not shaped this way (a population line must start with two
 * spaces) - both an ordinary one-line error and a message with zero
 * candidate lines hit this same null, so a caller cannot use it to tell
 * those two cases apart. What null DOES guarantee is the other direction:
 * a caller never misreads some unrelated plain sentence as a zero-length
 * populations list.
 */
export function parseAmbiguousPopulations(
  message: string,
): { intro: string; populations: string[] } | null {
  const lines = message.split('\n');
  const rest = lines.slice(1);
  if (rest.length === 0 || !rest.every((l) => l.startsWith('  '))) return null;
  return { intro: lines[0], populations: rest.map((l) => l.slice(2)) };
}
