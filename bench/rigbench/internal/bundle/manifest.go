package bundle

// Manifest is the run's self-description. It is the only mutable part of a
// bundle before sealing; afterwards the bundle hash covers everything else.
type Manifest struct {
	RunID      string `json:"run_id"`
	DeviceID   string `json:"device_id"`
	PlatformID string `json:"platform_id"`
	Workload   string `json:"workload"`
	Pass       int    `json:"pass"`
	// Scenario names the save-scenario or route the capture followed (§C4b),
	// e.g. an early-game vs late-game measurement point. Empty when the
	// workload has no scenario concept (most synthetic/micro recipes).
	Scenario string `json:"scenario,omitempty"`

	// Settings the runner WROTE, plus the hash of the config file it read back.
	// This is what makes "ran at 1440p high" a fact rather than a claim (§A2).
	// An imported run (CaptureSource=="imported") never has a SettingsHash:
	// nothing here read a config file back to confirm Settings was actually
	// applied - Settings is the operator's claim, not a verified fact. See
	// CaptureSource.
	Settings     map[string]string `json:"settings"`
	SettingsHash string            `json:"settings_hash"`

	// NativeScore is a workload's own reported figure (Blender samples/min,
	// y-cruncher seconds). Nil when the workload does not emit one. Pointer,
	// not float64, so "no score" is never indistinguishable from zero.
	NativeScore     *float64 `json:"native_score,omitempty"`
	NativeScoreUnit string   `json:"native_score_unit,omitempty"`

	// Validity gates (§E4). A scored run requires both true.
	Primed      bool `json:"primed"`
	CacheWarmed bool `json:"cache_warmed"`
	// LimitersLifted lists the frame limiters rigbench lifted for this pass (gamerun --uncap),
	// e.g. ["game: Vertical Sync", "dxvk: syncInterval"]. Empty = none were lifted.
	LimitersLifted   []string `json:"limiters_lifted,omitempty"`
	ShaderCacheState string   `json:"shader_cache_state"` // cold | warmed | precompiled-present

	// Provenance.
	CaptureTool     string `json:"capture_tool"`
	CaptureVersion  string `json:"capture_tool_version"`
	RigbenchVersion string `json:"rigbench_version"`
	// CaptureSource distinguishes three provenances. "runner": rigbench
	// executed the run itself start-to-finish (preflight doctor gate,
	// in-process settings write, warm-up guaranteed). "imported":
	// `rigbench import --format mangohud` - an externally-produced log a
	// human captured by hand (no preflight gate, no verified settings hash,
	// no warm-up guarantee - the weakest of the three). "benchmark":
	// `rigbench import --format cyberpunk` (or another native-benchmark
	// adapter) - the GAME's own benchmark-mode writer produced this data,
	// which is STRONGER evidence than a hand MangoHud capture: no
	// menu/loading contamination (the trace IS the benchmark), and when a
	// summary is supplied its settings are read back from the game itself
	// rather than claimed by the operator (see SettingsHash). Deliberately
	// NOT bookkeeping: none of the three may ever be indistinguishable from
	// another (plan §A1). Empty only for manifests built before this field
	// existed.
	CaptureSource string `json:"capture_source"` // runner | imported | benchmark | ""
	PowerSource   string `json:"power_source"`   // wall | gpu-only | none
	StorageSource string `json:"storage_source"` // internal | external
	SteamBuildID  string `json:"steam_build_id"`
	StartedAt     string `json:"started_at"` // RFC3339
	// Notes is free-text operator context (e.g. what went wrong, what route
	// was played) - never parsed, never scored.
	Notes string `json:"notes,omitempty"`

	// AmbientC is the room temperature the operator stated once per session
	// (the video pipeline's one deliberately manual field). A POINTER with
	// omitempty for two reasons: "not stated" must never look like 0 C, and a
	// nil pointer marshals to NOTHING, so every bundle sealed before this field
	// existed re-marshals to exactly the bytes it was hashed over - Verify keeps
	// passing on the existing corpus (pinned by TestAmbientCAbsentIsOmitted). A
	// non-pointer or non-omitempty field here would have broken every sealed
	// bundle's hash.
	AmbientC *float64 `json:"ambient_c,omitempty"`

	// Files maps a file name in the bundle to its sha256. Written by Seal.
	Files map[string]string `json:"files"`
	// BundleHash is the sha256 of the manifest's own JSON (with BundleHash blanked),
	// computed by Seal. Transitively covers both the file contents and all manifest fields.
	BundleHash string `json:"bundle_hash"`
}
