// The single permission check-point every benchmark run entry point passes through before a run
// starts. LoadKit is GPL-3.0 software, so this never restricts who may run a benchmark; it exists so
// that anything a run needs from a hosted service (for example, uploading results to a leaderboard)
// is decided in one place, not scattered through every call site that can kick off a run.
//
// Deliberately no arguments and no tier logic here: adding a parameter or a branch pre-emptively
// would be guessing at a shape nothing has designed.
export interface BenchmarkPermission {
  permitted: true;
}

export function checkBenchmarkPermitted(): BenchmarkPermission {
  return { permitted: true };
}
