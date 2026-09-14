package main

import (
	"flag"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/device"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/record"
	"github.com/bunnystrike/rigbench/internal/registry"
	"github.com/bunnystrike/rigbench/internal/steamenv"
)

// provenance is everything about THIS machine a record stamps: hardware,
// software stack, and the operator's registry entry. Detection is
// best-effort - on a machine with no /proc (the Mac) it fails, and the record
// then falls back to the bundle's own device_id/platform_id with empty
// details rather than refusing to exist.
type provenance struct {
	root  fs.FS
	dev   device.Info
	plat  platform.Info
	reg   *registry.Device
	devOK bool
}

func detectProvenance(sysroot, registryPath string) provenance {
	if sysroot == "" {
		sysroot = "/"
	}
	p := provenance{root: os.DirFS(sysroot)}
	if dev, err := device.Detect(p.root); err == nil {
		p.dev, p.devOK = dev, true
	}
	p.plat, _ = platform.Detect(p.root)
	if registryPath == "" {
		registryPath = registry.DefaultPath()
	}
	if reg, err := registry.Load(registryPath); err == nil && p.dev.ID != "" {
		p.reg = reg.ByDeviceID(p.dev.ID)
	} else if err != nil {
		fmt.Fprintf(os.Stderr, "rigbench: WARNING - %v; records will carry no device label\n", err)
	}
	return p
}

// forManifest fills identity from the bundle when detection failed or
// disagrees. The bundle is the evidence; a record must cite ITS ids.
func (p provenance) forManifest(m bundle.Manifest) (device.Info, platform.Info, *registry.Device) {
	dev, plat, reg := p.dev, p.plat, p.reg
	if m.DeviceID != "" && dev.ID != m.DeviceID {
		dev = device.Info{ID: m.DeviceID}
		reg = nil
	}
	if m.PlatformID != "" && plat.ID != m.PlatformID {
		plat = platform.Info{ID: m.PlatformID}
	}
	return dev, plat, reg
}

// steamFacts reads the appmanifest build id and the Proton build for appid
// from the Steam library under sysroot. "" means not found - never a guess.
func steamFacts(root fs.FS, steamapps, appid string) (buildID, proton string) {
	if appid == "" {
		return "", ""
	}
	if steamapps == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", ""
		}
		steamapps = steamenv.DefaultSteamapps(home)
	}
	rel := steamenv.RootRel(steamapps)
	if v, err := steamenv.BuildID(root, rel, appid); err == nil {
		buildID = v
	}
	if v, err := steamenv.ProtonVersion(root, rel, appid); err == nil {
		proton = v
	}
	return buildID, proton
}

// titleFactsFor derives what the recipe knows about a workload.
func titleFactsFor(recipes map[string]gamerecipe.GameRecipe, workload, goos string) record.TitleFacts {
	var tf record.TitleFacts
	r, ok := recipes[workload]
	if !ok {
		return tf
	}
	tf.AppID = r.AppID
	tf.Kind = r.EffectiveKind()
	if plat, ok := r.PlatformFor(goos, ""); ok {
		tf.RunMode = plat.RunMode
	}
	return tf
}

// recordEmitOptions is what the import, gamerun and record commands pass to
// emitRecordForBundle. Suite-level facts are nil/empty outside a suite run.
type recordEmitOptions struct {
	recordsRoot string
	prov        provenance
	recipes     map[string]gamerecipe.GameRecipe
	steamapps   string
	goos        string

	suite     *record.SuiteRef
	preset    string
	variant   string
	label     string
	tier      string
	telemetry *record.Telemetry
	ambientC  *float64
}

// emitRecordForBundle writes the canonical record for one sealed bundle and
// returns the record's path.
func emitRecordForBundle(bundleDir string, o recordEmitOptions) (string, error) {
	facts, err := record.FromBundleDir(bundleDir)
	if err != nil {
		return "", err
	}
	dev, plat, reg := o.prov.forManifest(facts.Manifest)
	tf := titleFactsFor(o.recipes, facts.Manifest.Workload, o.goos)
	tf.Label, tf.Tier = o.label, o.tier
	var rt record.RuntimeFacts
	if tf.RunMode != "native" {
		var proton string
		tf.AppmanifestBuildID, proton = steamFacts(o.prov.root, o.steamapps, tf.AppID)
		if proton != "" {
			rt = record.RuntimeFacts{Proton: proton, ProtonSource: "compatdata-version"}
		}
	} else {
		tf.AppmanifestBuildID, _ = steamFacts(o.prov.root, o.steamapps, tf.AppID)
	}
	rec, err := record.Build(record.Inputs{
		Manifest: &facts.Manifest, MetricsJSON: facts.MetricsJSON, BundleDir: bundleDir, Trace: facts.Trace,
		Device: dev, Registry: reg, Platform: plat, Runtime: rt, Title: tf,
		Suite: o.suite, Preset: o.preset, Variant: o.variant,
		Telemetry: o.telemetry, AmbientC: o.ambientC,
	})
	if err != nil {
		return "", err
	}
	return record.Write(o.recordsRoot, rec)
}

// runRecord is `rigbench record`: backfill records from sealed bundles.
func runRecord(args []string) int {
	fs := flag.NewFlagSet("record", flag.ContinueOnError)
	recordsRoot := fs.String("records", "runs", "records root: <records>/<date>/<device_id>/<run_id>.json")
	bundleRoot := fs.String("bundles", "", "emit a record for EVERY sealed bundle under this root")
	recipeDir := fs.String("recipes", "recipes/games", "game recipe directory (appid / kind / run_mode per workload)")
	steamapps := fs.String("steamapps", "", "Steam library steamapps dir for build id + Proton detection (default $HOME/.local/share/Steam/steamapps)")
	sysroot := fs.String("sysroot", "/", "filesystem root for device/OS detection (a fixture dir for tests; the real / on a device)")
	registryPath := fs.String("registry", "", "device registry (default ~/.rigbench/devices.json)")
	label := fs.String("label", "", "title display label to stamp (optional)")
	tier := fs.String("tier", "", "title tier A|B|C to stamp (optional)")
	fs.Usage = func() {
		fmt.Fprint(os.Stderr, `usage: rigbench record [--bundles <root> | <bundle-dir>...] [flags]

Writes the canonical run record for sealed bundles: one JSON document per
bundle at <records>/<YYYY-MM-DD>/<device_id>/<run_id>.json. The record is a
derived view - identity, settings and metrics are copied from the bundle
verbatim; device/OS/runtime provenance is detected from --sysroot; the title's
build id and Proton build are read from the Steam library. Nothing is typed.

flags:
`)
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	dirs := fs.Args()
	if *bundleRoot != "" {
		entries, err := os.ReadDir(*bundleRoot)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench record:", err)
			return 1
		}
		for _, e := range entries {
			if e.IsDir() {
				dirs = append(dirs, filepath.Join(*bundleRoot, e.Name()))
			}
		}
	}
	if len(dirs) == 0 {
		fmt.Fprintln(os.Stderr, "rigbench record: name at least one bundle dir, or --bundles <root>")
		return 2
	}
	recipes, err := gamerecipe.Load(*recipeDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "rigbench record: WARNING - %v; records will carry no appid/kind\n", err)
	}
	o := recordEmitOptions{
		recordsRoot: *recordsRoot, prov: detectProvenance(*sysroot, *registryPath),
		recipes: recipes, steamapps: *steamapps, goos: goosForRecords(),
		label: *label, tier: *tier,
	}
	if !o.prov.devOK {
		fmt.Fprintln(os.Stderr, "rigbench record: NOTE - this machine's hardware could not be detected; records cite the bundle's own device_id with no CPU/GPU details (pass --sysroot on a fixture, or run on the device)")
	}
	failed := 0
	for _, d := range dirs {
		if _, err := os.Stat(filepath.Join(d, "manifest.json")); err != nil {
			continue // not a bundle dir
		}
		p, err := emitRecordForBundle(d, o)
		if err != nil {
			fmt.Fprintf(os.Stderr, "rigbench record: %s: %v\n", d, err)
			failed++
			continue
		}
		fmt.Println(p)
	}
	if failed > 0 {
		return 1
	}
	return 0
}

// goosForRecords lets a fixture-root run on the Mac still resolve a recipe's
// linux platform (the fixture IS a Linux box). RIGBENCH_RECORD_GOOS overrides.
func goosForRecords() string {
	if v := strings.TrimSpace(os.Getenv("RIGBENCH_RECORD_GOOS")); v != "" {
		return v
	}
	return runtimeGOOS()
}

// passRecorder emits a canonical record after each sealed pass when
// --records was given. A record write failure is reported but never fails
// the pass: the bundle is already sealed and indexed, and the record can be
// regenerated later with `rigbench record`.
type passRecorder struct {
	enabled    bool
	bundleRoot string
	opts       recordEmitOptions
}

func (p passRecorder) after(sealed bundle.Manifest) {
	if !p.enabled {
		return
	}
	path, err := emitRecordForBundle(filepath.Join(p.bundleRoot, sealed.RunID), p.opts)
	if err != nil {
		fmt.Fprintf(os.Stderr, "rigbench: WARNING - record for %s not written: %v (re-run 'rigbench record' later)\n", sealed.RunID, err)
		return
	}
	fmt.Printf("  record:          %s\n", path)
}
