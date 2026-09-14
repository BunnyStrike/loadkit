package suite

import "strings"

// Failure reason codes. The code is a coarse, stable bucket for charts and
// site caveats ("3 of 12 cells blocked by anti-cheat"); the raw message
// always travels beside it as failure_detail so nothing is lost.
const (
	ReasonCompatOnly      = "compat_only"       // tier C: never launched, by policy
	ReasonNotRunnableHere = "not_runnable_here" // no recipe / no platform for this GOOS
	ReasonSessionMismatch = "session_mismatch"  // recipe wants the other session mode
	ReasonLaunchFailed    = "launch_failed"
	ReasonNoResult        = "no_result" // game ran, no result file / MangoHud log / frames
	ReasonImportRefused   = "import_refused"
	ReasonSettingsFailed  = "settings_failed"
	ReasonStopFailed      = "stop_failed"
	ReasonTerminated      = "terminated" // SIGINT/SIGTERM
	ReasonSaveGuard       = "save_guard" // fixed-route cloud/save isolation refused
	ReasonUnknown         = "unknown"
)

// ClassifyFailure buckets a gamerun failure message (the status file's error
// or a Summary.Failures line) into a reason code. Order matters: the more
// specific phrases are matched first.
func ClassifyFailure(msg string) string {
	m := strings.ToLower(msg)
	switch {
	case m == "":
		return ReasonUnknown
	case strings.Contains(m, "terminated by"):
		return ReasonTerminated
	case strings.Contains(m, "requires a ") && strings.Contains(m, "session"):
		return ReasonSessionMismatch
	case strings.Contains(m, "steam cloud") || strings.Contains(m, "save isolation") || strings.Contains(m, "curated save"):
		return ReasonSaveGuard
	case strings.Contains(m, "import:") || strings.Contains(m, "refusing to import") || strings.Contains(m, "refusing to seal"):
		return ReasonImportRefused
	case strings.Contains(m, "settings:"):
		return ReasonSettingsFailed
	case strings.Contains(m, "launch:") || strings.Contains(m, "launch failed"):
		return ReasonLaunchFailed
	case strings.Contains(m, "stop:") || strings.Contains(m, "stop_failed"):
		return ReasonStopFailed
	case strings.Contains(m, "result:") || strings.Contains(m, "no benchmark result") ||
		strings.Contains(m, "no mangohud log") || strings.Contains(m, "no frames") ||
		strings.Contains(m, "capture hold") || strings.Contains(m, "slice capture window") ||
		strings.Contains(m, "no standalone result"):
		return ReasonNoResult
	case strings.Contains(m, "not found in") || strings.Contains(m, "not runnable") || strings.Contains(m, "no platform section"):
		return ReasonNotRunnableHere
	default:
		return ReasonUnknown
	}
}
