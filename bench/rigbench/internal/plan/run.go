package plan

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/capture"
	"github.com/bunnystrike/rigbench/internal/device"
	"github.com/bunnystrike/rigbench/internal/doctor"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/recipe"
	"github.com/bunnystrike/rigbench/internal/schema"
	"github.com/bunnystrike/rigbench/internal/sensors"
	"github.com/bunnystrike/rigbench/internal/store"
)

// defaultToolsRoot is used when Options.ToolsRoot is unset - the same
// default the `run` CLI flag uses. Local development runs rigbench from the
// repo root, where "tools" is a real relative directory.
const defaultToolsRoot = "tools"

// toolsPathConvention is the prefix every recipe workdir is written with
// (see recipes/*.yaml). See resolveWorkdir for why it gets stripped rather
// than joined verbatim.
const toolsPathConvention = "tools/"

// Options configure an execution.
type Options struct {
	RecipeDir     string
	BundleRoot    string
	StorePath     string
	WallURL       string
	StorageSource string // internal | external

	// ToolsRoot is where workload binaries actually live on this machine.
	// Recipe workdirs are written as "tools/<name>" by convention - a path
	// relative to the repo checkout, which is exactly right when running
	// from the repo (the default, ToolsRoot=="tools"). A real device's
	// layout differs: on the Steam Machine fixture the tools root is the
	// absolute path /home/deck/rigbench-tools, and it contains blender/ and
	// y-cruncher/ directly (no nested "tools/" component) - so the
	// convention prefix must be stripped and the remainder joined onto
	// whatever root the operator configured. See resolveWorkdir.
	ToolsRoot string

	SkipWarmup bool // ONLY for debugging; a scored run requires a warm-up pass first
	AckDoctor  bool // acknowledge doctor gaps and proceed anyway
}

// Execute runs every workload for every pass, sealing one bundle per pass.
//
// Every sealed bundle is verified (bundle.Verify) before it is indexed - a
// bundle that fails its own tamper check is worthless as evidence, so a
// failure here aborts the whole plan rather than being logged and skipped.
func Execute(p Plan, o Options) error {
	root := os.DirFS("/")

	rep := doctor.Run(root, o.WallURL)
	fmt.Print(rep.String())
	if !rep.OK() && !o.AckDoctor {
		return fmt.Errorf("doctor reported failures; fix them or pass --ack-doctor to proceed deliberately")
	}

	// Detected independently from rep.Device/rep.Platform (doctor.Run already
	// computed both internally) rather than reused from the report: doing so
	// keeps a device/platform identification failure a hard stop even under
	// --ack-doctor. AckDoctor exists to let an operator proceed past sensor
	// and session gaps that only narrow what a run can claim - it must never
	// let a run through that doesn't know what device or platform it's on,
	// since that would corrupt every run id and index row this plan produces.
	dev, err := device.Detect(root)
	if err != nil {
		return err
	}
	plat, err := platform.Detect(root)
	if err != nil {
		return err
	}
	recipes, err := recipe.Load(o.RecipeDir)
	if err != nil {
		return err
	}
	st, err := store.Open(o.StorePath)
	if err != nil {
		return err
	}
	defer st.Close()

	var srcs []sensors.Source
	if gpu, err := sensors.NewHwmon(root); err == nil {
		srcs = append(srcs, gpu)
	}
	if o.WallURL != "" {
		srcs = append(srcs, sensors.NewWall(o.WallURL))
	}
	powerSource := sensors.PowerSource(srcs)

	toolsRoot := o.ToolsRoot
	if toolsRoot == "" {
		toolsRoot = defaultToolsRoot
	}

	for _, w := range p.Workloads {
		id := w.ID
		r, ok := recipes[id]
		if !ok {
			return fmt.Errorf("plan %s: no recipe for workload %q", p.Name, id)
		}
		tgt, ok := r.Platforms[goosKey()]
		if !ok {
			fmt.Printf("skip %s: no %s target\n", id, goosKey())
			continue
		}
		workdir := resolveWorkdir(toolsRoot, tgt.Workdir)

		// The warm-up pass exists to fault in a hot shader/JIT cache before
		// anything gets timed - a cold cache measures compilation, not
		// hardware, and looks exactly like a real result if it isn't
		// discarded. Its output is thrown away unconditionally: it is never
		// added to a bundle, never scored, and never indexed.
		if !o.SkipWarmup {
			fmt.Printf("warm-up %s (discarded)\n", id)
			if _, _, err := runOnce(tgt, workdir); err != nil {
				return fmt.Errorf("warm-up %s: %w", id, err)
			}
		}

		for pass := 1; pass <= p.Passes; pass++ {
			fmt.Printf("run %s pass %d/%d\n", id, pass, p.Passes)

			sampler := sensors.NewSampler(srcs, 250*time.Millisecond)
			sampler.Start()
			out, framesPath, runErr := runOnce(tgt, workdir)
			samples := sampler.Stop()
			if runErr != nil {
				return fmt.Errorf("%s pass %d: %w", id, pass, runErr)
			}

			runID := fmt.Sprintf("%s-%s-%s-%d-%d", dev.ID, plat.ID, id, pass, time.Now().Unix())

			m, err := buildManifest(dev, plat, id, pass, tgt, out, powerSource, o.StorageSource, !o.SkipWarmup, runID)
			if err != nil {
				return fmt.Errorf("%s pass %d: %w", id, pass, err)
			}

			var mt metrics.Metrics
			if framesPath != "" {
				tr, err := parseFrames(framesPath)
				if err != nil {
					return fmt.Errorf("%s pass %d: %w", id, pass, err)
				}
				mt = metrics.Compute(tr)
				if line, capped := mt.FrameCapWarning(); capped {
					fmt.Printf("  FRAME CAP: %s\n", line)
				}
				if line, multi := mt.MultiRegimeWarning(); multi {
					fmt.Printf("  MULTI-REGIME: %s\n", line)
				}
			}

			dir := filepath.Join(o.BundleRoot, runID)
			sealed, err := sealPass(dir, m, out, samples, framesPath, mt)
			if framesPath != "" {
				// runOnce wrote the MangoHud log into its own os.MkdirTemp
				// directory; sealPass has already copied it into the bundle
				// (as frames.csv) by this point, whether sealing succeeded
				// or failed, so the temp copy is safe to discard now rather
				// than accumulating across every pass of a capturing
				// workload. Best-effort: a cleanup failure here must not
				// mask the real sealPass error/result above.
				_ = os.RemoveAll(filepath.Dir(framesPath))
			}
			if err != nil {
				return fmt.Errorf("%s pass %d: %w", id, pass, err)
			}

			if err := st.RecordRun(sealed, mt); err != nil {
				return fmt.Errorf("%s pass %d: index: %w", id, pass, err)
			}
			fmt.Printf("  sealed %s\n", sealed.BundleHash[:12])
		}
	}
	return nil
}

// resolveWorkdir joins a recipe target's workdir onto a configurable tools
// root, stripping the "tools/" convention prefix recipes are written with
// (see recipes/*.yaml and Options.ToolsRoot's doc comment). An empty workdir
// (7zip: "7z" is on PATH, nothing to resolve) passes through unchanged so
// runOnce leaves the child process's working directory alone rather than
// forcing it into the tools root for no reason.
func resolveWorkdir(toolsRoot, workdir string) string {
	if workdir == "" {
		return ""
	}
	return filepath.Join(toolsRoot, strings.TrimPrefix(workdir, toolsPathConvention))
}

// buildManifest assembles one run's manifest from what actually happened.
//
// It errors when the recipe declares a score_regex but recipe.ExtractScore
// found nothing in out: ExtractScore already returns an ok flag for exactly
// this reason (see its doc comment) - a workload that was expected to emit a
// score and didn't is a failure to surface, and returning here (before any
// bundle is written) turns that into a hard stop instead of a bundle whose
// NativeScore is silently nil, or worse, whose ok flag gets dropped and the
// figure recorded as an outright 0.
func buildManifest(dev device.Info, plat platform.Info, workload string, pass int, tgt recipe.Target, out, powerSource, storageSource string, cacheWarmed bool, runID string) (bundle.Manifest, error) {
	m := bundle.Manifest{
		RunID:      runID,
		DeviceID:   dev.ID,
		PlatformID: plat.ID,
		Workload:   workload,
		Pass:       pass,
		Settings:   tgt.Settings,
		// Primed is unconditionally true: recipes at this tier (synthetic /
		// micro) carry no in-game settings to misconfigure, so there is
		// nothing this runner could fail to prime. A game_benchmark recipe
		// that writes real graphics settings will need this to reflect
		// whether that write was confirmed - not yet built.
		Primed:           true,
		CacheWarmed:      cacheWarmed,
		ShaderCacheState: shaderState(cacheWarmed),
		CaptureTool:      tgt.Capture,
		// CaptureSource is unconditionally "runner": this manifest is only ever
		// built from a pass this process itself executed start-to-finish, with
		// a preflight doctor gate and a discarded warm-up pass before it
		// (Execute, above). An externally-produced log becomes a bundle only
		// through `rigbench import`, which stamps "imported" instead - see
		// bundle.Manifest.CaptureSource.
		CaptureSource: "runner",
		// RigbenchVersion is deliberately left zero-value here: bundle.Writer.Seal
		// stamps it from internal/version itself, so setting it here would
		// only be overwritten - see bundle.Writer.Seal.
		PowerSource:   powerSource,
		StorageSource: storageSource,
		StartedAt:     time.Now().UTC().Format(time.RFC3339),
	}
	if tgt.ScoreRegex != "" {
		v, ok := recipe.ExtractScore(tgt, out)
		if !ok {
			return bundle.Manifest{}, fmt.Errorf(
				"%s: recipe declares score_regex %q but no score was found in the workload's output; refusing to record a run with a missing score",
				workload, tgt.ScoreRegex)
		}
		m.NativeScore = &v
		m.NativeScoreUnit = tgt.ScoreUnit
	}
	return m, nil
}

func shaderState(cacheWarmed bool) string {
	if cacheWarmed {
		return "warmed"
	}
	return "cold"
}

// runOnce executes the workload in dir (already resolved via
// resolveWorkdir) and returns its combined stdout/stderr plus the path to a
// frametime log if the target captured one. Sensor sampling runs
// concurrently in the caller, so this function does not touch the sampler.
func runOnce(t recipe.Target, dir string) (string, string, error) {
	if len(t.Command) == 0 {
		return "", "", fmt.Errorf("recipe target has no command")
	}
	cmd := exec.Command(t.Command[0], t.Command[1:]...)
	cmd.Dir = dir

	var framesDir string
	if t.Capture == "mangohud" {
		var err error
		framesDir, err = os.MkdirTemp("", "rigbench-frames-")
		if err != nil {
			return "", "", err
		}
		cmd.Env = append(os.Environ(),
			"MANGOHUD=1",
			fmt.Sprintf("MANGOHUD_CONFIG=output_folder=%s,autostart_log=1,log_duration=%d", framesDir, t.DurationS),
		)
	}

	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	err := cmd.Run()
	if err != nil {
		return out.String(), "", fmt.Errorf("%v: %w\n%s", t.Command, err, out.String())
	}

	if framesDir != "" {
		logs, _ := filepath.Glob(filepath.Join(framesDir, "*.csv"))
		if len(logs) == 0 {
			return out.String(), "", fmt.Errorf("capture was requested but MangoHud wrote no log to %s", framesDir)
		}
		return out.String(), logs[0], nil
	}
	return out.String(), "", nil
}

// parseFrames reads and normalises a MangoHud frametime log into a trace.
// metrics.Compute takes it from here - it already excludes frames the
// parser flagged corrupt (capture.Trace.ValidFrames), so nothing further is
// needed on this side to keep a known-bad MangoHud row out of a scored
// metric.
func parseFrames(path string) (capture.Trace, error) {
	f, err := os.Open(path)
	if err != nil {
		return capture.Trace{}, err
	}
	defer f.Close()
	return capture.NewMangoHud().Parse(f)
}

// sealPass writes the pass's evidence into a bundle and seals it. mt is
// written as metrics.json so the bundle is self-describing: the SQLite index
// is a DERIVED artifact (see internal/store/store.go) and rebuilding it from
// bundles - which `rigbench index` does - is impossible if the computed
// metrics live only in the index that is being rebuilt. Recomputing them from
// frames.csv is not an option: that file is the raw adapter format and the
// manifest does not record which adapter produced it.
//
// sealPass also seals the bundle, verifies the seal, and returns the
// manifest read back from the sealed directory - never the in-memory copy
// passed in - so what gets indexed by the caller is provably what was
// sealed to disk, not what this process merely thinks it wrote.
func sealPass(dir string, m bundle.Manifest, stdout string, samples []sensors.Sample, framesPath string, mt metrics.Metrics) (bundle.Manifest, error) {
	w, err := bundle.New(dir)
	if err != nil {
		return bundle.Manifest{}, err
	}
	if err := w.Add("stdout.txt", strings.NewReader(stdout)); err != nil {
		return bundle.Manifest{}, err
	}
	var sensorCSV bytes.Buffer
	if err := sensors.WriteCSV(&sensorCSV, samples); err != nil {
		return bundle.Manifest{}, err
	}
	if err := w.Add("sensors.csv", &sensorCSV); err != nil {
		return bundle.Manifest{}, err
	}
	if framesPath != "" {
		if err := addFile(w, "frames.csv", framesPath); err != nil {
			return bundle.Manifest{}, err
		}
	}
	if err := AddMetrics(w, mt); err != nil {
		return bundle.Manifest{}, err
	}

	w.SetManifest(m)
	if _, err := w.Seal(); err != nil {
		return bundle.Manifest{}, err
	}

	// A sealed bundle that fails its own verification is worthless as
	// evidence (spec §B4) - caught here, before this run is ever indexed or
	// reported as done, rather than left for someone downstream to discover.
	if err := bundle.Verify(dir); err != nil {
		return bundle.Manifest{}, fmt.Errorf("sealed bundle at %s failed to verify: %w", dir, err)
	}

	return bundle.Open(dir)
}

// AddMetrics writes mt into the bundle as metrics.json, refusing to seal a
// document its own published schema rejects. That check is here rather than at
// read time because metrics.schema.json is a CLOSED contract (additionalProperties
// false) consumed by couchrig, Games Revealed and loadkit: a struct field added
// without a matching schema entry is a silent breaking change for them, and
// failing at seal time turns it into a loud one for us.
//
// Exported so both sealing paths - plan.sealPass for a runner bundle and
// doImport (cmd/rigbench/import.go) for an imported one - go through this
// single implementation instead of each carrying its own copy of the
// marshal/validate/Add sequence. Two copies agreeing today proves nothing
// about them still agreeing after the next change to either one; one
// function makes that drift impossible instead of merely unlikely.
func AddMetrics(w *bundle.Writer, mt metrics.Metrics) error {
	raw, err := json.Marshal(mt)
	if err != nil {
		return fmt.Errorf("marshaling metrics: %w", err)
	}
	if err := schema.ValidateMetrics(raw); err != nil {
		return fmt.Errorf("computed metrics do not satisfy metrics.schema.json: %w", err)
	}
	return w.Add("metrics.json", bytes.NewReader(raw))
}

func addFile(w *bundle.Writer, name, path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return w.Add(name, f)
}

// goosKey is the recipe platform key for the machine this binary runs on.
// runtime.GOOS already returns exactly "linux" / "windows", which are the
// recipe platform keys used in recipes/*.yaml.
func goosKey() string { return runtime.GOOS }
