// This file backs `rigbench import` - turning a capture log that rigbench did
// not itself produce into a sealed, indexed bundle.
//
// Why this exists at all: `rigbench run` can only bundle a workload it
// executed. Every real game benchmark is menu-gated (the findings log, §H7), so a
// game capture is made either by a human playing a route with MangoHud
// logging via Steam launch options, or (stronger evidence - the findings log,
// "benchmark-mode games self-report clean per-frame data") by the game's OWN
// benchmark mode writing its own per-frame trace. Either way the result is a
// loose file with no manifest, no hash, no device/platform attribution -
// useless under the project's own evidence rule (spec §B4: a number that
// cannot be traced to a bundle hash may never be published). import closes
// that gap by running the capture through the exact same seal/verify/index
// path `run` uses, minus the parts only `run` itself can guarantee (see
// CaptureSource below).
//
// --format selects the parser: "mangohud" (default - a human-played capture,
// CaptureSource=imported) or "cyberpunk" (Cyberpunk 2077's own
// benchmarkResults/*/frames.csv, optionally paired with --summary pointing at
// the sibling summary.json; CaptureSource=benchmark - the game's own report
// is authoritative and stronger than a hand MangoHud capture, so its settings
// win over an operator-typed --settings claim; see doImport).
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"flag"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/capture"
	"github.com/bunnystrike/rigbench/internal/device"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/plan"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/store"
)

func runImport(args []string) int {
	fs := flag.NewFlagSet("import", flag.ContinueOnError)
	format := fs.String("format", "mangohud", "capture log format: mangohud|cyberpunk|alien-isolation|source-timedemo|metro-exodus|sottr|superbench")
	logPath := fs.String("log", "", "path to a capture log (required) - a MangoHud CSV for --format mangohud, "+
		"or a Cyberpunk benchmarkResults/*/frames.csv for --format cyberpunk")
	summaryPath := fs.String("summary", "", "path to the sibling summary.json (--format cyberpunk only; optional "+
		"but recommended - the game's own native score + settings, authoritative over --settings)")
	workload := fs.String("workload", "", "workload id this capture belongs to (required)")
	settingsRaw := fs.String("settings", "", "comma-separated key=value settings actually used in the capture, "+
		"e.g. resolution=1920x1080,preset=high,upscaler=off (required, UNLESS --format cyberpunk --summary is "+
		"given: the summary's own settings are used instead, and win over any --settings keys they also name)")
	scenario := fs.String("scenario", "", "scenario/route id this capture followed, if any (spec §C4b)")
	buildID := fs.String("build-id", "", "steam build id of the game (the appmanifest \"buildid\") - stamped as steam_build_id for formats that don't self-report one (alien-isolation, source-timedemo, mangohud). A self-reported build (--format cyberpunk's summary) still wins. Provenance needs this for a benchmark row to be APPROVED downstream.")
	pass := fs.Int("pass", 1, "pass number this capture represents")
	deviceID := fs.String("device", "", "device id the capture was made on (default: detect THIS machine - "+
		"pass explicitly when importing on a machine other than the one that made the capture, e.g. the corpus "+
		"Mac importing a capture made on a Linux device)")
	platformID := fs.String("platform", "", "platform id the capture was made on (default: detect THIS machine; "+
		"same override rule as --device)")
	storageSource := fs.String("storage-source", "internal", "internal|external")
	primed := fs.Bool("primed", false, "the in-game settings above were confirmed applied before this capture "+
		"(default false: a human-played capture has no preflight gate to prove this, so the honest default is unproven)")
	cacheWarmed := fs.Bool("cache-warmed", false, "the shader/asset cache was warmed before this capture "+
		"(default false: same reasoning as --primed - an unattended run can prove it, a human cannot)")
	bundleRoot := fs.String("bundles", "bundles", "where to write the sealed bundle")
	storePath := fs.String("store", "index.sqlite", "sqlite index path")
	notes := fs.String("notes", "", "free-text notes about this capture (route played, anything unusual)")
	recordsRoot := fs.String("records", "", "also write the canonical run record under this root (<records>/<date>/<device_id>/<run_id>.json); empty = no record")
	ambientRaw := fs.String("ambient-c", "", "ambient room temperature in C during the capture; sealed into the manifest and the record")
	sysroot := fs.String("sysroot", "/", "filesystem root for the record's device/OS detection (a fixture dir when importing on another machine)")
	registryPath := fs.String("registry", "", "device registry for the record's device label (default ~/.rigbench/devices.json)")
	recipeDir := fs.String("recipes", "recipes/games", "game recipe dir, so the record can carry the workload's appid/kind and read its build id + Proton")
	steamapps := fs.String("steamapps", "", "Steam library steamapps dir for the record's build id + Proton detection")
	fs.Usage = func() {
		fmt.Fprint(os.Stderr, `usage: rigbench import --log <capture> --workload <id> [--settings k=v,k=v] [flags]

Turns a capture log that rigbench did not itself produce into a sealed,
verified, indexed bundle. Refuses to import a log that does not parse - never
fabricates or partially salvages a trace.

--format mangohud (default): a MangoHud CSV a human captured by hand. The
resulting manifest is stamped capture_source=imported, primed=false and
cache_warmed=false unless --primed/--cache-warmed are passed explicitly:
this is weaker evidence than a run rigbench itself executed (no preflight
gate, no verified settings hash, no warm-up guarantee) and must never be
indistinguishable from one. --settings is required.

--format cyberpunk: Cyberpunk 2077's own benchmarkResults/*/frames.csv,
optionally paired with --summary pointing at the sibling summary.json. The
resulting manifest is stamped capture_source=benchmark - the GAME's own
benchmark-mode writer is stronger evidence than a hand MangoHud capture (no
menu/loading contamination). When --summary is given, its averageFps becomes
native_score, its settings (preset/resolution/upscaler/ray tracing/vsync)
populate Settings and WIN over any --settings keys they also name (the
game's own report outranks the operator's claim), and its gameVersion is
recorded as steam_build_id. --settings becomes optional in that case.

--format alien-isolation: Alien: Isolation's own benchmark-mode CSV (5 named
scene rows + a Summary row + an Engine Settings readback). Like --format
cyberpunk, this is stamped capture_source=benchmark - it is the game's own
benchmark writer, not a hand MangoHud capture. Unlike cyberpunk, this format
reports PER-SCENE AGGREGATE values, not a per-frame trace: there is no
per-frame data to compute percentile lows, stutter, pacing, or cap/regime
detection from, so the resulting metrics leave those at their honest zero
value (metrics.Metrics.Aggregate=true) rather than fabricate one. No
--summary equivalent exists for this format. --settings is required.

--format source-timedemo: a Source-engine timedemo <demo> <statsfile>
result (Portal 2, Half-Life 2, Black Mesa, L4D2 and other Source-engine
games) - the statsfile or a -condebug console.log containing the console's
own "<N> frames <SECONDS> seconds <FPS> fps ( <MS> ms/f) <VAR> fps
variability" result line. Like --format alien-isolation, this is stamped
capture_source=benchmark and reports a single AGGREGATE average fps, not a
per-frame trace, so percentile lows, stutter, pacing, and cap/regime
detection stay at their honest zero value (metrics.Metrics.Aggregate=true).
If the log contains multiple result lines (a console.log accumulated across
several runs), the LAST one is used. No --summary equivalent exists for this
format. --settings is required.

--format metro-exodus: Metro Exodus's own benchmark-mode CSV (the desktop
benchmark GUI's "res_csv" export - a per-frame "frame, fps, time" table).
Like --format alien-isolation and --format source-timedemo, this is stamped
capture_source=benchmark - it is the game's own benchmark writer, not a hand
MangoHud capture. UNLIKE those two formats, this one reports PER-FRAME data
(one row per presented frame, not a scene/run average), so the resulting
metrics get the full distribution: percentile lows, stutter, pacing, and
cap/regime detection (metrics.Metrics.Aggregate=false). No --summary
equivalent exists for this format. --settings is required.

--format sottr: Shadow of the Tomb Raider's own benchmark frametimes log
(Feral Interactive's Linux port - the "Frame, Time (ms), Delta (ms) ,
Memory (mb)" table written to ~/.local/share/feral-interactive/Shadow of
the Tomb Raider/SaveData/<run>_frametimes_<timestamp>.txt). Like the three
formats above this is stamped capture_source=benchmark - it is the game's
own benchmark writer, not a hand MangoHud capture - and like --format
metro-exodus it reports PER-FRAME data, covering all three benchmark scenes
in one file, so the metrics get the full distribution: percentile lows,
stutter, pacing, and cap/regime detection (metrics.Metrics.Aggregate=false).
Point --log at the combined *_frametimes_* file, NOT at a per-scene
*_feral_<scene>_benchmark* file: those record the level-load time as frame
0's frame_time_ms (377405 ms on the 2026-07-30 capture), which is why the
game's own summary reports "Min FPS: 0.0". The game also writes a plain-text
summary beside the log carrying its own Average/Min/Max FPS and the full
settings block - read it to cross-check what this adapter computes. No
--summary equivalent exists for this format. --settings is required.

flags:
`)
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}

	if *format != "mangohud" && *format != "cyberpunk" && *format != "alien-isolation" && *format != "source-timedemo" && *format != "metro-exodus" && *format != "sottr" && *format != "superbench" {
		fmt.Fprintln(os.Stderr, `rigbench import: --format must be "mangohud", "cyberpunk", "alien-isolation", "source-timedemo", "metro-exodus", "sottr", or "superbench"`)
		return 2
	}
	if strings.TrimSpace(*logPath) == "" {
		fmt.Fprintln(os.Stderr, "rigbench import: --log is required")
		return 2
	}
	if strings.TrimSpace(*workload) == "" {
		fmt.Fprintln(os.Stderr, "rigbench import: --workload is required")
		return 2
	}
	if *format != "cyberpunk" && strings.TrimSpace(*summaryPath) != "" {
		fmt.Fprintln(os.Stderr, "rigbench import: --summary is only valid with --format cyberpunk")
		return 2
	}
	if strings.TrimSpace(*settingsRaw) == "" && !settingsSelfReported(*format, *summaryPath) {
		fmt.Fprintln(os.Stderr, "rigbench import: --settings is required (unless --format cyberpunk --summary is "+
			"given, or --format superbench, both of which supply their own readback) - a bundle with no recorded "+
			"settings can never be compared against anything")
		return 2
	}
	if *storageSource != "internal" && *storageSource != "external" {
		fmt.Fprintln(os.Stderr, `rigbench import: --storage-source must be "internal" or "external"`)
		return 2
	}
	if *pass < 1 {
		fmt.Fprintln(os.Stderr, "rigbench import: --pass must be >= 1")
		return 2
	}
	var ambientC *float64
	if strings.TrimSpace(*ambientRaw) != "" {
		v, err := strconv.ParseFloat(strings.TrimSpace(*ambientRaw), 64)
		if err != nil {
			fmt.Fprintf(os.Stderr, "rigbench import: --ambient-c %q is not a number\n", *ambientRaw)
			return 2
		}
		ambientC = &v
	}

	var settings map[string]string
	if strings.TrimSpace(*settingsRaw) != "" {
		var err error
		settings, err = parseSettings(*settingsRaw)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench import:", err)
			return 2
		}
	}

	sealed, mt, err := doImport(os.DirFS("/"), importOptions{
		Format:        *format,
		LogPath:       *logPath,
		SummaryPath:   *summaryPath,
		Workload:      *workload,
		Settings:      settings,
		BuildID:       *buildID,
		Scenario:      *scenario,
		Pass:          *pass,
		DeviceID:      *deviceID,
		PlatformID:    *platformID,
		StorageSource: *storageSource,
		Primed:        *primed,
		CacheWarmed:   *cacheWarmed,
		BundleRoot:    *bundleRoot,
		StorePath:     *storePath,
		Notes:         *notes,
		AmbientC:      ambientC,
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench import:", err)
		return 1
	}

	printImportSummary(sealed, mt)
	if *recordsRoot != "" {
		recipes, rerr := gamerecipe.Load(*recipeDir)
		if rerr != nil {
			fmt.Fprintf(os.Stderr, "rigbench import: WARNING - %v; the record will carry no appid/kind\n", rerr)
		}
		p, rerr := emitRecordForBundle(filepath.Join(*bundleRoot, sealed.RunID), recordEmitOptions{
			recordsRoot: *recordsRoot, prov: detectProvenance(*sysroot, *registryPath), recipes: recipes,
			steamapps: *steamapps, goos: goosForRecords(),
		})
		if rerr != nil {
			fmt.Fprintln(os.Stderr, "rigbench import: record:", rerr)
			return 1
		}
		fmt.Printf("  record:          %s\n", p)
	}
	return 0
}

// importOptions is doImport's input - split out from runImport's flags so the
// import logic itself is testable without going through flag parsing or
// os.DirFS("/").
type importOptions struct {
	Format      string // "mangohud" (default) | "cyberpunk" | "alien-isolation" | "source-timedemo" | "metro-exodus" | "sottr" | "superbench"
	LogPath     string
	SummaryPath string // cyberpunk only; optional
	Workload    string
	Settings    map[string]string
	// BuildID is an operator-stated steam build id (the appmanifest "buildid"),
	// stamped as steam_build_id ONLY for formats that don't self-report one.
	// --format cyberpunk reads the build from its summary and that wins;
	// alien-isolation/source-timedemo/mangohud have no such field, so without
	// this their gameBuildId is empty and couchrig can never APPROVE the row.
	BuildID       string
	Scenario      string
	Pass          int
	DeviceID      string // override; empty means detect
	PlatformID    string // override; empty means detect
	StorageSource string
	Primed        bool
	CacheWarmed   bool
	// LimitersLifted lists the frame limiters gamerun --uncap lifted for this pass, e.g.
	// ["game: Vertical Sync", "dxvk: syncInterval"]. Empty (the default) = none were lifted.
	LimitersLifted []string
	BundleRoot     string
	StorePath      string
	Notes          string
	// AmbientC is the session's stated room temperature; nil = not stated.
	AmbientC *float64
}

// importNow is the clock doImport stamps a new bundle with; tests replace it.
var importNow = time.Now

// doImport parses the log, resolves device/platform identity, seals a
// bundle, verifies it, indexes it, and returns the sealed manifest (read back
// from disk, never the in-memory copy - see plan.sealPass for why that
// distinction matters) plus its computed metrics.
//
// root is the filesystem device/platform detection reads from - os.DirFS("/")
// in production, a fixture FS in tests.
func doImport(root fs.FS, o importOptions) (bundle.Manifest, metrics.Metrics, error) {
	// 1. Parse the log FIRST, before anything else touches disk. A log that
	// does not parse must produce no bundle at all - never a partial or
	// fabricated one (spec §A1.1, plan A1 behaviour #1).
	raw, err := os.ReadFile(o.LogPath)
	if err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, fmt.Errorf("reading %s: %w", o.LogPath, err)
	}

	var (
		tr          capture.Trace
		adapterName string
		sb          *capture.SuperbenchRun
	)
	switch o.Format {
	case "cyberpunk":
		tr, err = capture.NewCyberpunkBenchmark().Parse(bytes.NewReader(raw))
		adapterName = "a Cyberpunk benchmark frames.csv"
	case "alien-isolation":
		tr, err = capture.NewAlienIsolation().Parse(bytes.NewReader(raw))
		adapterName = "an Alien: Isolation benchmark CSV"
	case "source-timedemo":
		tr, err = capture.NewSourceTimedemo().Parse(bytes.NewReader(raw))
		adapterName = "a Source-engine timedemo result"
	case "metro-exodus":
		tr, err = capture.NewMetroExodus().Parse(bytes.NewReader(raw))
		adapterName = "a Metro Exodus benchmark CSV"
	case "sottr":
		tr, err = capture.NewSOTTR().Parse(bytes.NewReader(raw))
		adapterName = "a Shadow of the Tomb Raider benchmark frametimes log"
	case "superbench":
		var run capture.SuperbenchRun
		run, err = capture.ParseSuperbench(bytes.NewReader(raw))
		// The headline is zone frames only; zones use the full run (sb) below.
		tr, sb = run.HeadlineTrace(), &run
		adapterName = "a superbench result file"
	case "mangohud", "":
		tr, err = capture.NewMangoHud().Parse(bytes.NewReader(raw))
		adapterName = "a MangoHud log"
	default:
		// An unrecognised --format must never silently fall through to
		// mangohud - that would parse a log written in one format using
		// another format's column names, producing plausible-looking wrong
		// numbers instead of an obvious failure (the same "never guess"
		// discipline ErrUnknownHeader enforces inside each adapter). This
		// path is normally unreachable from the CLI (runImport validates
		// --format before calling doImport), but doImport is also called
		// directly (as it is here, and in tests) without going through that
		// gate, so it must not trust its own caller.
		return bundle.Manifest{}, metrics.Metrics{}, fmt.Errorf(
			"rigbench import: unknown --format %q (want mangohud, cyberpunk, alien-isolation, source-timedemo, metro-exodus, sottr, or superbench)", o.Format)
	}
	if err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, fmt.Errorf(
			"refusing to import %s: it did not parse as %s: %w", o.LogPath, adapterName, err)
	}
	if sb != nil {
		for _, w := range sb.Warnings {
			fmt.Fprintln(os.Stderr, "rigbench import: WARNING -", w)
		}
	}

	devID, err := resolveDeviceID(root, o.DeviceID)
	if err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, err
	}
	platID, err := resolvePlatformID(root, o.PlatformID)
	if err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, err
	}

	mt := metrics.Compute(tr)
	if sb != nil {
		spans := make([]metrics.ZoneSpan, len(sb.Meta.Zones))
		for i, z := range sb.Meta.Zones {
			spans[i] = metrics.ZoneSpan{ID: z.ID, Name: z.Name, TStartMs: z.TStartMs, TEndMs: z.TEndMs}
		}
		mt.Zones = metrics.ComputeZones(sb.Trace.Frames, sb.Zone, sb.GPUMs, spans)
	}

	// REFUSE a capture that emitted more than one present per displayed frame
	// (metrics/pairedpresent.go). This is deliberately stricter than the
	// frame-cap warning further down: a capped run is an honest measurement of
	// a capped configuration and merely not comparable, so it warns and
	// imports. A paired-present run makes fps_avg WRONG - it is
	// 1000/mean(frametime) over every present, so phantom presents halve the
	// mean and it reports roughly twice the displayed rate.
	//
	// Nothing else catches this. isCorruptFrametime compares a frame's
	// frametime against its own elapsed-column delta, and a phantom present is
	// internally consistent - it really was presented a fraction of a
	// millisecond after the previous one. The data is not corrupt; it is
	// describing something other than displayed frames, and the resulting
	// figure is entirely plausible for the resolution. Left alone it would
	// publish clean and wrong.
	//
	// Refused here, before anything is written, for the same "never a partial
	// or fabricated bundle" reason as the parse and summary steps around it.
	if mt.PairedPresents {
		return bundle.Manifest{}, metrics.Metrics{}, fmt.Errorf(
			"refusing to import %s: the capture emitted more than one present per displayed frame "+
				"(%.1f%% of frames are implausibly fast, %.0f%% of them immediately after a normal frame), "+
				"so fps_avg would report roughly twice the displayed rate. "+
				"Capture this title through a renderer that presents once per frame, or fix the capture, "+
				"before importing - the raw log is still on disk as evidence",
			o.LogPath, 100*mt.PairedPresentFraction, 100*mt.PairedPresentAlternation)
	}

	// 2. If a Cyberpunk summary.json was supplied, fold it in: it is the
	// GAME's own read-back of what it actually rendered (native score +
	// settings), so it outranks the operator's --settings claim exactly the
	// way a runner's own config-file readback would (see SettingsHash
	// below). Parsed here, still before anything is written, for the same
	// "never a partial or fabricated bundle" reason as step 1: a malformed
	// summary must refuse the whole import, not silently import frames-only.
	var (
		summaryRaw      []byte
		nativeScore     *float64
		nativeScoreUnit string
		settingsHash    string
		steamBuildID    string
	)
	settings := o.Settings
	if o.Format == "cyberpunk" && strings.TrimSpace(o.SummaryPath) != "" {
		summaryRaw, err = os.ReadFile(o.SummaryPath)
		if err != nil {
			return bundle.Manifest{}, metrics.Metrics{}, fmt.Errorf("reading summary %s: %w", o.SummaryPath, err)
		}
		summary, err := capture.ParseCyberpunkSummary(bytes.NewReader(summaryRaw))
		if err != nil {
			return bundle.Manifest{}, metrics.Metrics{}, fmt.Errorf(
				"refusing to import: summary %s did not parse: %w", o.SummaryPath, err)
		}

		score := summary.Data.AverageFps
		nativeScore = &score
		nativeScoreUnit = "fps_avg"
		steamBuildID = summary.Data.GameVersion

		// Merge: start from whatever the operator typed (if anything - now
		// optional when a summary is given), then let every key the summary
		// itself speaks to win. This keeps any extra operator-only context
		// (a key --settings named that the summary doesn't cover) while
		// making the game's own report authoritative wherever they overlap.
		merged := make(map[string]string, len(settings)+6)
		for k, v := range settings {
			merged[k] = v
		}
		for k, v := range summary.Data.Settings() {
			merged[k] = v
		}
		settings = merged

		// SettingsHash: the runner path (plan.go) hashes a config file it
		// read back to CONFIRM Settings was actually applied - that's what
		// makes SettingsHash meaningful there (manifest.go's doc comment).
		// summary.json plays exactly that role here: it is the game's own
		// read-back of what it rendered, not a typed claim, so hashing the
		// exact bytes this import read is the direct analogue - unlike a
		// plain --format mangohud import (or a --format cyberpunk one with
		// no --summary), which has no such readback and leaves this empty.
		settingsHash = sha256Hex(summaryRaw)
	}

	// superbench's meta line is the harness's own readback of what it ran
	// (applied resolution, preset, build): it outranks the operator's claim
	// exactly like cyberpunk's summary.json above, and is hashed as the
	// settings readback for the same reason.
	if sb != nil {
		merged := make(map[string]string, len(settings)+3)
		for k, v := range settings {
			merged[k] = v
		}
		merged["resolution"] = sb.Meta.ResolutionApplied
		merged["preset"] = sb.Meta.Preset
		// The build is part of what was measured: store.SettingsKey groups by
		// settings, so without this, different superbench builds would pool
		// into one aggregate (steam_build_id is not part of the grouping).
		merged["superbench_build"] = sb.Meta.BuildID
		settings = merged
		settingsHash = sha256Hex([]byte(sb.MetaLine))
		steamBuildID = sb.Meta.BuildID
	}

	// A format that self-reports a build (cyberpunk's summary above) wins;
	// otherwise take the operator-supplied --build-id so non-self-reporting
	// formats (alien-isolation, source-timedemo, mangohud) still carry the
	// gameBuildId their approval provenance needs.
	if steamBuildID == "" {
		steamBuildID = strings.TrimSpace(o.BuildID)
	}

	// RunID is deterministic - a hash of the raw log bytes (and, when
	// present, the summary bytes too), not a wall-clock timestamp like
	// plan.Execute uses for a run it just performed. That is deliberate: the
	// physical event being recorded is the capture itself, which already
	// happened, so importing the SAME log (and summary) under the SAME
	// device/platform/workload/pass twice must resolve to the SAME run_id.
	// store.RecordRun upserts on run_id, so a repeated import reseals and
	// re-indexes the identical row instead of silently accumulating
	// duplicates - safe to re-run import after fixing a typo in --notes, and
	// impossible to double-count one capture in a comparison by accident.
	// Folding the summary bytes into the hash (when present) matters here
	// specifically: two imports of the identical frames.csv paired with two
	// DIFFERENT summary.json files are not the same evidence and must not
	// collide onto one run_id.
	contentHash := sha256Hex(raw)
	if summaryRaw != nil {
		contentHash = sha256Hex(append(append([]byte{}, raw...), summaryRaw...))
	}
	runID := fmt.Sprintf("import-%s-%s-%s-p%d-%s", devID, platID, o.Workload, o.Pass, contentHash[:12])

	// CaptureSource is the whole point of this command (plan A1 behaviour
	// #5): an imported bundle must never be indistinguishable from one
	// `rigbench run` produced start-to-finish - or, for a native-benchmark
	// format, from a plain hand MangoHud capture. "benchmark" (--format
	// cyberpunk) is the game's OWN benchmark-mode writer: no menu/loading
	// contamination (the trace IS the benchmark, unlike a MangoHud log that
	// may span the whole session), which is why it is treated as stronger
	// evidence than "imported" even without a summary.json. "imported"
	// (--format mangohud, the default) had no preflight doctor gate; its
	// Settings is the operator's claim unless a summary overrode it above
	// (not read back from a config file - SettingsHash stays empty in that
	// case), and Primed/CacheWarmed default false because a human cannot
	// prove either the way an unattended run can.
	captureSource := "imported"
	if o.Format == "cyberpunk" || o.Format == "alien-isolation" || o.Format == "source-timedemo" || o.Format == "metro-exodus" || o.Format == "sottr" || o.Format == "superbench" {
		captureSource = "benchmark"
	}

	m := bundle.Manifest{
		RunID:           runID,
		DeviceID:        devID,
		PlatformID:      platID,
		Workload:        o.Workload,
		Pass:            o.Pass,
		Scenario:        o.Scenario,
		Settings:        settings,
		SettingsHash:    settingsHash,
		NativeScore:     nativeScore,
		NativeScoreUnit: nativeScoreUnit,
		Primed:          o.Primed,
		CacheWarmed:     o.CacheWarmed,
		LimitersLifted:  o.LimitersLifted,
		// ShaderCacheState mirrors plan.shaderState's mapping so an imported
		// bundle and a runner bundle report the same vocabulary for the same
		// claim - "cache_warmed" is the operator-facing flag either way.
		ShaderCacheState: shaderCacheState(o.CacheWarmed),
		CaptureTool:      tr.Source, // "mangohud" or "cyberpunk-benchmark" - from the adapter that actually parsed this log
		CaptureSource:    captureSource,
		StorageSource:    o.StorageSource,
		SteamBuildID:     steamBuildID,
		StartedAt:        importNow().UTC().Format(time.RFC3339),
		Notes:            o.Notes,
		AmbientC:         o.AmbientC,
	}

	dir := filepath.Join(o.BundleRoot, runID)
	// Re-importing the same evidence keeps the first import's timestamp.
	// started_at is part of bundle_hash, so a fresh one would give identical
	// content a different hash whenever the clock had moved on a second.
	if prev, err := bundle.Open(dir); err == nil && prev.RunID == runID && prev.StartedAt != "" {
		m.StartedAt = prev.StartedAt
	}
	w, err := bundle.New(dir)
	if err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, err
	}
	if err := w.Add("frames.csv", bytes.NewReader(raw)); err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, err
	}
	if summaryRaw != nil {
		// The summary is evidence too - keep it in the bundle so a consumer
		// can see exactly what the game reported, not just the settings this
		// import distilled from it.
		if err := w.Add("summary.json", bytes.NewReader(summaryRaw)); err != nil {
			return bundle.Manifest{}, metrics.Metrics{}, err
		}
	}

	// mt is written as metrics.json here for the same reason plan.sealPass
	// writes it for a runner bundle: the SQLite index is a DERIVED artifact
	// (internal/store/store.go) and `rigbench index` cannot rebuild it from
	// bundles that never recorded the metrics in the first place. Both
	// sealing paths share plan.AddMetrics rather than each carrying their
	// own marshal/validate/Add sequence - see that function's doc comment
	// for why the schema check happens at seal time against a closed
	// contract.
	if err := plan.AddMetrics(w, mt); err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, err
	}

	w.SetManifest(m)
	if _, err := w.Seal(); err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, err
	}

	// A sealed bundle that fails its own verification is worthless as
	// evidence (spec §B4) - caught here, before this run is ever indexed or
	// reported as done, exactly as plan.sealPass does for a runner bundle.
	if err := bundle.Verify(dir); err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, fmt.Errorf("sealed bundle at %s failed to verify: %w", dir, err)
	}
	sealed, err := bundle.Open(dir)
	if err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, err
	}

	st, err := store.Open(o.StorePath)
	if err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, err
	}
	defer st.Close()
	if err := st.RecordRun(sealed, mt); err != nil {
		return bundle.Manifest{}, metrics.Metrics{}, fmt.Errorf("indexing %s: %w", runID, err)
	}

	return sealed, mt, nil
}

// resolveDeviceID returns override if set, otherwise detects the device this
// process is running on. device.Detect already fails loudly when it finds no
// identifying hardware (no /proc/cpuinfo, no DMI, no GPU) - exactly the
// corpus-home-Mac case plan A1 calls out: "on a machine where detection
// cannot work, --device becomes required rather than silently producing a
// garbage id." That failure is surfaced here with the concrete fix (pass
// --device) rather than device.Detect's more generic error alone.
func resolveDeviceID(root fs.FS, override string) (string, error) {
	if strings.TrimSpace(override) != "" {
		return override, nil
	}
	dev, err := device.Detect(root)
	if err != nil {
		return "", fmt.Errorf("could not detect this machine's device id (%w) - pass --device explicitly. "+
			"This is expected on a machine with no /proc or DMI info (e.g. the Mac importing a capture made on "+
			"a Linux device); use the device id `rigbench doctor` reported ON THE DEVICE THAT MADE THE CAPTURE", err)
	}
	return dev.ID, nil
}

// resolvePlatformID mirrors resolveDeviceID for the platform id.
// platform.Detect never itself returns an error (it degrades every field to
// "" rather than failing), so unlike resolveDeviceID this function supplies
// the "detection did not work" signal itself: OS and Kernel both empty means
// neither /etc/os-release nor /proc/sys/kernel/osrelease was readable - the
// same no-/proc condition device.Detect fails outright on. Letting that
// through as plat.ID would mint a real-looking id from nothing (spec's
// "garbage id" plan A1 warns against), so it is refused here instead.
func resolvePlatformID(root fs.FS, override string) (string, error) {
	if strings.TrimSpace(override) != "" {
		return override, nil
	}
	plat, _ := platform.Detect(root) // Detect(root) never returns a non-nil error
	if plat.OS == "" && plat.Kernel == "" {
		return "", fmt.Errorf("could not detect this machine's platform id (no /etc/os-release or " +
			"/proc/sys/kernel/osrelease found) - pass --platform explicitly. This is expected on a machine " +
			"with no /proc info (e.g. the Mac importing a capture made on a Linux device); use the platform id " +
			"`rigbench doctor` reported ON THE DEVICE THAT MADE THE CAPTURE")
	}
	return plat.ID, nil
}

// settingsSelfReported reports whether the capture itself supplies settings
// strong enough to make the operator's --settings flag optional: --format
// cyberpunk with a --summary (the game's own summary.json settings block) or
// --format superbench (the harness's own meta-line readback - see the sb
// block in doImport). Every other format has no such readback, so --settings
// stays required for them - a bundle with no recorded settings can never be
// compared against anything.
func settingsSelfReported(format, summaryPath string) bool {
	return (format == "cyberpunk" && strings.TrimSpace(summaryPath) != "") || format == "superbench"
}

// parseSettings parses "key=value,key=value" into a map, rejecting anything
// ambiguous outright rather than dropping it: a silently missing or
// silently-overwritten setting makes a bundle claim less than it should, or
// worse, claim wrongly (plan A1, "--settings parsing").
func parseSettings(raw string) (map[string]string, error) {
	out := map[string]string{}
	for _, pair := range strings.Split(raw, ",") {
		pair = strings.TrimSpace(pair)
		if pair == "" {
			return nil, fmt.Errorf("--settings: empty pair in %q (stray comma?)", raw)
		}
		k, v, ok := strings.Cut(pair, "=")
		if !ok {
			return nil, fmt.Errorf("--settings: malformed pair %q (want key=value)", pair)
		}
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		if k == "" {
			return nil, fmt.Errorf("--settings: empty key in pair %q", pair)
		}
		if v == "" {
			return nil, fmt.Errorf("--settings: empty value for key %q in pair %q - a setting that claims "+
				"nothing should not be recorded at all", k, pair)
		}
		if _, dup := out[k]; dup {
			return nil, fmt.Errorf("--settings: duplicate key %q - ambiguous which value is the real one", k)
		}
		out[k] = v
	}
	return out, nil
}

func shaderCacheState(cacheWarmed bool) string {
	if cacheWarmed {
		return "warmed"
	}
	return "cold"
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// printImportSummary reports what the capture contains so the operator can
// judge whether it is sane BEFORE it goes into a comparison (plan A1,
// "Report what the capture contains") - frame count, corrupt-frame count,
// duration, fps_avg, 1% low, and the bundle hash. fps_avg sitting suspiciously
// close to a round number (60, 30, 144...) is exactly the frame-cap signature
// plan A2 formalizes later; this summary is what lets a human notice it on
// the spot in the meantime.
func printImportSummary(m bundle.Manifest, mt metrics.Metrics) {
	fmt.Printf("imported: %s pass %d (%s)\n", m.Workload, m.Pass, m.RunID)
	fmt.Printf("  device:          %s\n", m.DeviceID)
	fmt.Printf("  platform:        %s\n", m.PlatformID)
	switch m.CaptureSource {
	case "benchmark":
		fmt.Printf("  capture_source:  %s (the game's own benchmark-mode writer - stronger evidence than a hand "+
			"MangoHud capture: no menu/loading contamination, and settings read back from the game itself when a "+
			"summary was given)\n", m.CaptureSource)
	default:
		fmt.Printf("  capture_source:  %s (no preflight gate, no verified settings hash unless noted below, no "+
			"warm-up guarantee - weaker evidence than a runner-produced bundle)\n", m.CaptureSource)
	}
	fmt.Printf("  capture_tool:    %s\n", m.CaptureTool)
	if m.SteamBuildID != "" {
		fmt.Printf("  build:           %s\n", m.SteamBuildID)
	}
	fmt.Printf("  primed:          %v\n", m.Primed)
	fmt.Printf("  cache_warmed:    %v\n", m.CacheWarmed)
	fmt.Printf("  frames:          %d valid, %d corrupt\n", mt.FrameCount, mt.CorruptFrames)
	fmt.Printf("  duration:        %.2fs\n", mt.DurationMs/1000)
	fmt.Printf("  fps_avg:         %.3f\n", mt.FPSAvg)
	fmt.Printf("  fps_1pct_low:    %.3f\n", mt.FPS1PercentLow)
	fmt.Printf("  fps_0.1pct_low:  %.3f\n", mt.FPS01PercentLow)
	if m.NativeScore != nil {
		fmt.Printf("  native_score:    %.4f %s (from the game's own summary - compare against fps_avg above, "+
			"independently computed from the per-frame trace)\n", *m.NativeScore, m.NativeScoreUnit)
	}
	if m.SettingsHash != "" {
		readback := "summary.json"
		if strings.HasPrefix(m.CaptureTool, "superbench/") {
			readback = "superbench meta line"
		}
		fmt.Printf("  settings_hash:   %s (hash of the %s this import read - settings below are read "+
			"back from the game, not the operator's claim)\n", m.SettingsHash, readback)
	}
	if len(m.Settings) > 0 {
		keys := make([]string, 0, len(m.Settings))
		for k := range m.Settings {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		fmt.Println("  settings:")
		for _, k := range keys {
			fmt.Printf("    %-16s %s\n", k+":", m.Settings[k])
		}
	}
	if line, capped := mt.FrameCapWarning(); capped {
		fmt.Printf("  FRAME CAP:       %s\n", line)
	}
	if line, multi := mt.MultiRegimeWarning(); multi {
		fmt.Printf("  MULTI-REGIME:    %s\n", line)
	}
	fmt.Printf("  bundle_hash:     %s\n", m.BundleHash)
}
