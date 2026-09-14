package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/gamerun"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/record"
	"github.com/bunnystrike/rigbench/internal/sensors"
	"github.com/bunnystrike/rigbench/internal/suite"
	"gopkg.in/yaml.v3"
)

func runtimeGOOS() string { return runtime.GOOS }

// runSuite dispatches `rigbench suite <run|cells>`.
func runSuite(args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: rigbench suite <run|cells> --suite <file> [flags]")
		return 2
	}
	switch args[0] {
	case "run":
		return runSuiteRun(args[1:])
	case "cells":
		return runSuiteCells(args[1:])
	default:
		fmt.Fprintf(os.Stderr, "rigbench suite: unknown subcommand %q (want run|cells)\n", args[0])
		return 2
	}
}

func runSuiteCells(args []string) int {
	fs := flag.NewFlagSet("suite cells", flag.ContinueOnError)
	suitePath := fs.String("suite", "", "suite file (required)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	s, err := suite.Load(*suitePath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench suite:", err)
		return 1
	}
	fmt.Printf("%s v%d - %d cell(s), %d pass(es) each unless overridden\n", s.ID, s.Version, len(s.Cells()), s.Passes)
	for _, c := range s.Cells() {
		flag := ""
		if c.Title.CompatOnly {
			flag = "  [compat-only -> blocked]"
		}
		fmt.Printf("  %-50s passes=%d settings=%s%s\n", c.Key(), c.Passes, c.SettingsFlag(), flag)
	}
	return 0
}

type suiteRunOpts struct {
	suitePath, recordsRoot, bundleRoot, storePath string
	recipeDir, routeDir, socketPath, steamapps    string
	sysroot, registryPath, deviceID, platformID   string
	statusDir                                     string
	only                                          string
	ambient                                       *float64
	interval                                      time.Duration
	dryRun                                        bool
}

func runSuiteRun(args []string) int {
	fs := flag.NewFlagSet("suite run", flag.ContinueOnError)
	var o suiteRunOpts
	fs.StringVar(&o.suitePath, "suite", "", "suite file, e.g. suites/games-revealed-standard.yaml (required)")
	fs.StringVar(&o.recordsRoot, "records", "runs", "records root: <records>/<date>/<device_id>/<run_id>.json + the run-set manifest")
	fs.StringVar(&o.bundleRoot, "bundles", "bundles", "where gamerun writes sealed bundles (records cite bundle dirs under here)")
	fs.StringVar(&o.storePath, "store", "index.sqlite", "sqlite index path (forwarded to gamerun)")
	fs.StringVar(&o.recipeDir, "recipes", "recipes/games", "game recipe directory")
	fs.StringVar(&o.routeDir, "routes", "routes", "route directory")
	fs.StringVar(&o.socketPath, "socket", defaultSocketPath, "unix socket of a running 'rigbench input serve'")
	fs.StringVar(&o.steamapps, "steamapps", "", "Steam library steamapps dir (build id + Proton detection; standalone install dirs)")
	fs.StringVar(&o.sysroot, "sysroot", "/", "filesystem root for device/OS/sensor detection (a fixture dir for tests)")
	fs.StringVar(&o.registryPath, "registry", "", "device registry (default ~/.rigbench/devices.json)")
	fs.StringVar(&o.deviceID, "device", "", "device id override (default: detect)")
	fs.StringVar(&o.platformID, "platform", "", "platform id override (default: detect)")
	fs.StringVar(&o.statusDir, "status-dir", "", "where per-cell gamerun status files go (default <records>/status)")
	fs.StringVar(&o.only, "only", "", "run only cells whose key (title/preset/variant) contains this substring")
	ambient := fs.String("ambient-c", "", "ambient temperature in C for this session (the ONE manual field; prompted once on a TTY when omitted)")
	fs.DurationVar(&o.interval, "interval", time.Second, "telemetry sample interval during each cell")
	fs.BoolVar(&o.dryRun, "dry-run", false, "print each cell's resolved gamerun invocation and exit without launching anything")
	fs.Usage = func() {
		fmt.Fprint(os.Stderr, `usage: rigbench suite run --suite <file> [flags]

Runs a suite's full matrix (titles x presets x variants x passes) on this
machine and emits ONE canonical record per run - including the cells that
fail, are not runnable here, or are compat-only - plus a run-set manifest
that is rewritten after every cell. Each cell is executed through the
existing 'rigbench gamerun' path exactly as an operator would invoke it; the
suite only decides what to run and records what happened. Power/thermal/fan
telemetry is sampled continuously across each cell and summarised per pass.

flags:
`)
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if o.suitePath == "" {
		fmt.Fprintln(os.Stderr, "rigbench suite run: --suite is required")
		return 2
	}
	if *ambient != "" {
		v, err := strconv.ParseFloat(*ambient, 64)
		if err != nil {
			fmt.Fprintf(os.Stderr, "rigbench suite run: --ambient-c %q is not a number\n", *ambient)
			return 2
		}
		o.ambient = &v
	}
	if o.statusDir == "" {
		o.statusDir = filepath.Join(o.recordsRoot, "status")
	}
	code, err := executeSuite(o)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench suite run:", err)
		return 1
	}
	return code
}

// promptAmbient asks once, only on a TTY, and accepts an empty answer as
// "not stated". An unattended run never blocks on this.
func promptAmbient() *float64 {
	fi, err := os.Stdin.Stat()
	if err != nil || fi.Mode()&os.ModeCharDevice == 0 {
		fmt.Fprintln(os.Stderr, "rigbench suite run: no --ambient-c and no TTY to ask on; ambient_c will be null on every record")
		return nil
	}
	fmt.Fprint(os.Stderr, "Ambient room temperature in C for this session (Enter to leave unstated): ")
	line, _ := bufio.NewReader(os.Stdin).ReadString('\n')
	line = strings.TrimSpace(line)
	if line == "" {
		return nil
	}
	v, err := strconv.ParseFloat(line, 64)
	if err != nil {
		fmt.Fprintf(os.Stderr, "rigbench suite run: %q is not a number; ambient_c left null\n", line)
		return nil
	}
	return &v
}

func executeSuite(o suiteRunOpts) (int, error) {
	s, err := suite.Load(o.suitePath)
	if err != nil {
		return 1, err
	}
	recipes, err := gamerecipe.Load(o.recipeDir)
	if err != nil {
		return 1, err
	}
	prov := detectProvenance(o.sysroot, o.registryPath)
	devID, platID := prov.dev.ID, prov.plat.ID
	if o.deviceID != "" {
		devID = o.deviceID
	}
	if o.platformID != "" {
		platID = o.platformID
	}
	if devID == "" || platID == "" {
		return 1, fmt.Errorf("this machine's device/platform could not be detected (no /proc or DMI under %s); pass --device and --platform, or --sysroot", o.sysroot)
	}
	if o.ambient == nil && !o.dryRun {
		o.ambient = promptAmbient()
	}
	goos := goosForRecords()

	cells := s.Cells()
	if o.only != "" {
		var kept []suite.Cell
		for _, c := range cells {
			if strings.Contains(c.Key(), o.only) {
				kept = append(kept, c)
			}
		}
		cells = kept
	}

	if o.dryRun {
		for _, c := range cells {
			argv, ladder, verdict := planCell(c, recipes, prov.plat, goos, o, "<runset>", devID, platID)
			switch {
			case verdict.status != "":
				fmt.Printf("%-50s -> %s (%s)\n", c.Key(), verdict.status, verdict.reason)
			default:
				fmt.Printf("%-50s -> rigbench gamerun %s\n", c.Key(), strings.Join(argv, " "))
				if ladder != "" {
					fmt.Printf("%-50s    ladder: %s\n", "", strings.ReplaceAll(strings.TrimSpace(ladder), "\n", " / "))
				}
			}
		}
		return 0, nil
	}

	started := time.Now()
	rs := suite.NewRunSet(s, devID, platID, started, o.ambient)
	if o.only != "" {
		// Cells filtered out are not attempted; say so rather than leave them
		// pending forever in the manifest.
		for i := range rs.Cells {
			if !strings.Contains(rs.Cells[i].Title+"/"+rs.Cells[i].Preset+"/"+rs.Cells[i].Variant, o.only) {
				rs.Cells[i].Status = string(record.StatusSkipped)
				reason := "filtered by --only"
				rs.Cells[i].FailureReason = strPtr(suite.ReasonNotRunnableHere)
				rs.Cells[i].FailureDetail = &reason
			}
		}
	}
	if _, err := rs.Write(o.recordsRoot); err != nil {
		return 1, err
	}
	if err := os.MkdirAll(o.statusDir, 0o755); err != nil {
		return 1, err
	}
	suiteRef := &record.SuiteRef{ID: s.ID, Version: s.Version, RunSet: rs.RunSetID}
	srcs := telemetrySources(prov, os.Getenv("RIGBENCH_WALL_METER_URL"))
	powerSource := sensors.PowerSource(srcs)
	fmt.Printf("suite %s v%d run-set %s: %d cell(s) on device %s platform %s; telemetry sources: %s\n",
		s.ID, s.Version, rs.RunSetID, len(cells), devID, platID, sourceNames(srcs))

	anyFailed := false
	for _, c := range cells {
		res := rs.Cell(c)
		cellStart := time.Now()
		res.StartedAt = strPtr(cellStart.UTC().Format(time.RFC3339))
		res.Status = "running"
		_, _ = rs.Write(o.recordsRoot)

		tf := titleFactsFor(recipes, c.Title.ID, goos)
		tf.Label, tf.Tier = c.Title.Label, c.Title.Tier
		var rt record.RuntimeFacts
		buildID, proton := steamFacts(prov.root, o.steamapps, tf.AppID)
		tf.AppmanifestBuildID = buildID
		if proton != "" && tf.RunMode != "native" {
			rt = record.RuntimeFacts{Proton: proton, ProtonSource: "compatdata-version"}
		}
		base := record.Inputs{
			Device: prov.dev, Registry: prov.reg, Platform: prov.plat, Runtime: rt, Title: tf,
			Suite: suiteRef, Preset: c.Preset, Variant: c.Variant, AmbientC: o.ambient,
			Workload: c.Title.ID, Settings: c.Settings,
		}
		if base.Device.ID == "" {
			base.Device.ID = devID
		}
		if base.Platform.ID == "" {
			base.Platform.ID = platID
		}

		argv, ladderYAML, verdict := planCell(c, recipes, prov.plat, goos, o, rs.RunSetID, devID, platID)
		if verdict.status != "" {
			// Not attempted: one record says why.
			rec := base
			rec.RunID = fmt.Sprintf("%s-%s-p1", rs.RunSetID, c.Slug())
			rec.CapturedAt, rec.RunIndex = cellStart, 1
			rec.Status, rec.FailureReason, rec.FailureDetail = verdict.status, verdict.reason, verdict.detail
			p, err := writeRecord(o.recordsRoot, rec)
			if err != nil {
				return 1, err
			}
			res.Status = string(verdict.status)
			res.FailureReason, res.FailureDetail = strPtr(verdict.reason), strPtr(verdict.detail)
			res.RunIDs = append(res.RunIDs, rec.RunID)
			res.FinishedAt = strPtr(time.Now().UTC().Format(time.RFC3339))
			fmt.Printf("cell %s: %s (%s) -> %s\n", c.Key(), verdict.status, verdict.reason, p)
			_, _ = rs.Write(o.recordsRoot)
			continue
		}

		var ladderPath string
		if ladderYAML != "" {
			ladderPath = filepath.Join(o.statusDir, rs.RunSetID+"-"+c.Slug()+".ladder.yaml")
			if err := os.WriteFile(ladderPath, []byte(ladderYAML), 0o644); err != nil {
				return 1, err
			}
			argv = append(argv, "--ladder", ladderPath)
		}
		statusPath := filepath.Join(o.statusDir, rs.RunSetID+"-"+c.Slug()+".status.json")
		argv = append(argv, "--status-file", statusPath)

		before := bundleDirs(o.bundleRoot)
		fmt.Printf("cell %s: rigbench gamerun %s\n", c.Key(), strings.Join(argv, " "))
		var sampler *sensors.Sampler
		if len(srcs) > 0 {
			sampler = sensors.NewSampler(srcs, o.interval)
			sampler.Start()
		}
		code := runGamerun(argv)
		var samples []sensors.Sample
		if sampler != nil {
			samples = sampler.Stop()
		}
		cellEnd := time.Now()

		var timelineRel string
		if len(samples) > 0 {
			name := rs.RunSetID + "-" + c.Slug() + ".telemetry.csv"
			dir := filepath.Join(o.recordsRoot, cellStart.UTC().Format("2006-01-02"), devID)
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return 1, err
			}
			f, err := os.Create(filepath.Join(dir, name))
			if err != nil {
				return 1, err
			}
			werr := sensors.WriteCSV(f, samples)
			f.Close()
			if werr != nil {
				return 1, werr
			}
			timelineRel = filepath.ToSlash(filepath.Join(cellStart.UTC().Format("2006-01-02"), devID, name))
		}

		st := readStatus(statusPath)
		windows := passWindows(st, cellStart, cellEnd)
		sealed := newBundles(o.bundleRoot, before)
		sealedPasses := map[int]bool{}
		for _, b := range sealed {
			facts, err := record.FromBundleDir(b.dir)
			if err != nil {
				fmt.Fprintf(os.Stderr, "cell %s: bundle %s: %v (recording the pass as failed)\n", c.Key(), b.dir, err)
				continue
			}
			rec := base
			rec.Manifest, rec.MetricsJSON, rec.Trace, rec.BundleDir = &facts.Manifest, facts.MetricsJSON, facts.Trace, b.dir
			if w, ok := windows[facts.Manifest.Pass]; ok && len(samples) > 0 {
				rec.Telemetry = record.TelemetryFromSamples(samples, w.from, w.to, powerSource, timelineRel)
			}
			rec.Status = record.StatusOK
			p, err := writeRecord(o.recordsRoot, rec)
			if err != nil {
				return 1, err
			}
			sealedPasses[facts.Manifest.Pass] = true
			res.RunIDs = append(res.RunIDs, facts.Manifest.RunID)
			res.PassesOK++
			fmt.Printf("cell %s: pass %d sealed %s -> %s\n", c.Key(), facts.Manifest.Pass, facts.Manifest.BundleHash[:12], p)
		}
		failLine := st.Error
		if failLine == "" && code != 0 {
			failLine = fmt.Sprintf("gamerun exited %d with no status error", code)
		}
		for pass := 1; pass <= c.Passes; pass++ {
			if sealedPasses[pass] {
				continue
			}
			rec := base
			rec.RunID = fmt.Sprintf("%s-%s-p%d", rs.RunSetID, c.Slug(), pass)
			rec.CapturedAt, rec.RunIndex = cellStart, pass
			if w, ok := windows[pass]; ok {
				rec.CapturedAt = w.from
			}
			detail := passFailureDetail(failLine, pass, len(windows) > 0)
			rec.Status, rec.FailureReason, rec.FailureDetail = record.StatusFailed, suite.ClassifyFailure(detail), detail
			p, err := writeRecord(o.recordsRoot, rec)
			if err != nil {
				return 1, err
			}
			res.RunIDs = append(res.RunIDs, rec.RunID)
			fmt.Printf("cell %s: pass %d FAILED (%s) -> %s\n", c.Key(), pass, rec.FailureReason, p)
		}
		if res.PassesOK == c.Passes {
			res.Status = string(record.StatusOK)
		} else {
			res.Status = string(record.StatusFailed)
			res.FailureReason = strPtr(suite.ClassifyFailure(failLine))
			res.FailureDetail = strPtr(failLine)
			anyFailed = true
		}
		res.FinishedAt = strPtr(cellEnd.UTC().Format(time.RFC3339))
		if _, err := rs.Write(o.recordsRoot); err != nil {
			return 1, err
		}
	}
	rs.Finish(time.Now())
	p, err := rs.Write(o.recordsRoot)
	if err != nil {
		return 1, err
	}
	fmt.Printf("run-set manifest: %s\n", p)
	if anyFailed {
		return 1, nil
	}
	return 0, nil
}

type cellVerdict struct {
	status record.Status
	reason string
	detail string
}

// planCell decides whether a cell can run here and, if so, builds the gamerun
// argv (and a one-rung ladder for benchmark-driven kinds). A non-empty
// verdict means "do not launch".
func planCell(c suite.Cell, recipes map[string]gamerecipe.GameRecipe, plat platform.Info, goos string,
	o suiteRunOpts, runsetID, devID, platID string) (argv []string, ladderYAML string, v cellVerdict) {
	if c.Title.CompatOnly {
		return nil, "", cellVerdict{record.StatusBlocked, suite.ReasonCompatOnly,
			"title is compat-only (tier C) in the suite; recorded as a compatibility check, not launched"}
	}
	r, ok := recipes[c.Title.ID]
	if !ok {
		return nil, "", cellVerdict{record.StatusSkipped, suite.ReasonNotRunnableHere,
			fmt.Sprintf("no recipe %q in %s", c.Title.ID, o.recipeDir)}
	}
	if _, ok := r.PlatformFor(goos, ""); !ok {
		return nil, "", cellVerdict{record.StatusSkipped, suite.ReasonNotRunnableHere,
			fmt.Sprintf("%s has no platform section for %s", r.ID, goos)}
	}
	if verdict, why := platform.SessionSatisfies(plat.Session, r.RequiresSession); verdict == platform.SessionMismatch {
		return nil, "", cellVerdict{record.StatusSkipped, suite.ReasonSessionMismatch,
			fmt.Sprintf("%s requires a %s session, but %s", r.ID, r.RequiresSession, why)}
	}
	argv = []string{
		"--game", r.ID, "--recipes", o.recipeDir, "--routes", o.routeDir,
		"--bundles", o.bundleRoot, "--store", o.storePath, "--socket", o.socketPath,
		"--device", devID, "--platform", platID, "--passes", strconv.Itoa(c.Passes),
	}
	if o.steamapps != "" {
		argv = append(argv, "--steamapps", o.steamapps)
	}
	if o.ambient != nil {
		argv = append(argv, "--ambient-c", strconv.FormatFloat(*o.ambient, 'f', -1, 64))
	}
	if buildID, _ := steamFacts(os.DirFS(o.sysroot), o.steamapps, r.AppID); buildID != "" {
		argv = append(argv, "--build-id", buildID)
	}
	if r.IsFixedRoute() {
		if flag := c.SettingsFlag(); flag != "" {
			argv = append(argv, "--settings", flag)
		}
	} else {
		ladderYAML = oneRungLadder(r.ID, c.Settings)
	}
	argv = append(argv, c.Title.Flags...)
	return argv, ladderYAML, cellVerdict{}
}

func oneRungLadder(game string, settings map[string]string) string {
	type ladder struct {
		Game  string              `yaml:"game"`
		Rungs []map[string]string `yaml:"rungs"`
	}
	if settings == nil {
		settings = map[string]string{}
	}
	b, _ := yaml.Marshal(ladder{Game: game, Rungs: []map[string]string{settings}})
	return string(b)
}

func writeRecord(root string, in record.Inputs) (string, error) {
	rec, err := record.Build(in)
	if err != nil {
		return "", err
	}
	return record.Write(root, rec)
}

func strPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func telemetrySources(p provenance, wallURL string) []sensors.Source {
	var srcs []sensors.Source
	if gpu, err := sensors.NewHwmon(p.root); err == nil {
		srcs = append(srcs, gpu)
	}
	if cpu, err := sensors.NewCPUTemp(p.root); err == nil {
		srcs = append(srcs, cpu)
	}
	if f, err := sensors.NewFans(p.root); err == nil {
		srcs = append(srcs, f)
	}
	if wallURL != "" {
		srcs = append(srcs, sensors.NewWall(wallURL))
	}
	return srcs
}

func sourceNames(srcs []sensors.Source) string {
	if len(srcs) == 0 {
		return "none"
	}
	names := make([]string, 0, len(srcs))
	for _, s := range srcs {
		names = append(names, s.Name())
	}
	return strings.Join(names, ",")
}

type bundleRef struct {
	dir string
}

func bundleDirs(root string) map[string]bool {
	out := map[string]bool{}
	entries, err := os.ReadDir(root)
	if err != nil {
		return out
	}
	for _, e := range entries {
		if e.IsDir() {
			out[e.Name()] = true
		}
	}
	return out
}

// newBundles lists sealed bundles under root that were not there before,
// sorted by pass so records are emitted in run order.
func newBundles(root string, before map[string]bool) []bundleRef {
	var out []bundleRef
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	type withPass struct {
		ref  bundleRef
		pass int
	}
	var found []withPass
	for _, e := range entries {
		if !e.IsDir() || before[e.Name()] {
			continue
		}
		dir := filepath.Join(root, e.Name())
		m, err := bundle.Open(dir)
		if err != nil {
			continue
		}
		found = append(found, withPass{bundleRef{dir}, m.Pass})
	}
	sort.Slice(found, func(i, j int) bool { return found[i].pass < found[j].pass })
	for _, f := range found {
		out = append(out, f.ref)
	}
	return out
}

func readStatus(path string) gamerun.Status {
	var st gamerun.Status
	b, err := os.ReadFile(path)
	if err != nil {
		return st
	}
	_ = json.Unmarshal(b, &st)
	return st
}

type window struct{ from, to time.Time }

// passWindows derives each pass's wall-clock span from the status file's
// events: pass N runs from its pass_started event to the next pass_started
// (or the cell's end). Second-resolution stamps are what the status writer
// records; the telemetry sampler is on a 1 s tick, so that is enough.
func passWindows(st gamerun.Status, cellStart, cellEnd time.Time) map[int]window {
	out := map[int]window{}
	type started struct {
		pass int
		at   time.Time
	}
	var starts []started
	for _, e := range st.Events {
		if e.Kind != "pass_started" {
			continue
		}
		at, err := time.Parse(time.RFC3339, e.At)
		if err != nil {
			continue
		}
		starts = append(starts, started{passNumber(e.Detail), at})
	}
	for i, s := range starts {
		to := cellEnd
		if i+1 < len(starts) {
			to = starts[i+1].at
		}
		if s.pass > 0 {
			out[s.pass] = window{s.at, to}
		}
	}
	_ = cellStart
	return out
}

// passNumber pulls N out of "rung 0 pass N" / "pass N".
func passNumber(detail string) int {
	fields := strings.Fields(detail)
	for i, f := range fields {
		if f == "pass" && i+1 < len(fields) {
			if n, err := strconv.Atoi(fields[i+1]); err == nil {
				return n
			}
		}
	}
	return 0
}

// failureForPass picks the failure line that names this pass out of the
// status file's "; "-joined error, or "" when none does.
func failureForPass(joined string, pass int) string {
	for _, line := range strings.Split(joined, "; ") {
		if passNumber(line) == pass {
			return line
		}
	}
	return ""
}

// passFailureDetail decides what a pass that never sealed a bundle says
// about itself. A line in the cell's error that names the pass wins. When
// NO pass ever started, the cell-level failure (a launch refusal, a missing
// platform, a session mismatch) is the pass's failure too - so it classifies
// the same way the cell does rather than as "unknown". Only when earlier
// passes did run is a later, unnamed pass "never started".
func passFailureDetail(cellError string, pass int, anyPassStarted bool) string {
	if line := failureForPass(cellError, pass); line != "" {
		return line
	}
	if cellError == "" {
		return "no bundle was sealed for this pass and gamerun reported no error"
	}
	if !anyPassStarted {
		return cellError
	}
	return "pass never started - the cell ended after an earlier failure: " + cellError
}
