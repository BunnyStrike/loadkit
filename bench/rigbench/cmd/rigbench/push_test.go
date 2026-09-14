package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/couchrig"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/quarantine"
	"github.com/bunnystrike/rigbench/internal/score"
	"github.com/bunnystrike/rigbench/internal/store"
)

// Alien: Isolation's settings file has no preset concept - only individual quality
// keys - so its recipe records none and couchrig would refuse the row. The operator
// flag fills that gap, but must never override what the run actually recorded.
func TestResolvePresetManifestWins(t *testing.T) {
	got, ok := resolvePreset(map[string]string{"preset": "Ultra"}, "High")
	if !ok || got != "Ultra" {
		t.Errorf("resolvePreset = (%q,%v), want (\"Ultra\",true) - the manifest is what actually ran", got, ok)
	}
}

func TestResolvePresetFallsBackToOverride(t *testing.T) {
	got, ok := resolvePreset(map[string]string{}, "  Ultra  ")
	if !ok || got != "Ultra" {
		t.Errorf("resolvePreset = (%q,%v), want (\"Ultra\",true)", got, ok)
	}
}

func TestResolvePresetRefusesWhenNeitherGiven(t *testing.T) {
	if got, ok := resolvePreset(map[string]string{"preset": "   "}, "  "); ok {
		t.Errorf("resolvePreset = (%q,true), want refused - a preset must never be invented", got)
	}
}

func rowWithRunID(hash, runID string) store.Row {
	var r store.Row
	r.Manifest.BundleHash = hash
	r.Manifest.RunID = runID
	r.Manifest.Workload = "alien-isolation"
	return r
}

// Quarantining the FIRST row of a workload must change which manifest is
// published. Aggregate_ filtering alone does not cover this: push picks its
// representative manifest from the raw rows.
func TestPushRepresentativeManifestSkipsQuarantinedRow(t *testing.T) {
	rows := []store.Row{
		rowWithRunID("aa", "run-contaminated"),
		rowWithRunID("bb", "run-clean-1"),
		rowWithRunID("cc", "run-clean-2"),
	}
	q := quarantine.NewForTest(map[string]quarantine.Entry{
		"aa": {Hash: "aa", Reason: "box collision", Source: "local"},
	})
	kept := filterQuarantined(rows, q)
	if len(kept) != 2 {
		t.Fatalf("kept %d rows, want 2", len(kept))
	}
	if kept[0].Manifest.RunID != "run-clean-1" {
		t.Errorf("representative run id = %q, want the first NON-quarantined row",
			kept[0].Manifest.RunID)
	}
}

// A workload whose every pass is quarantined must be skipped, not published
// as an empty aggregate.
func TestPushSkipsFullyQuarantinedWorkload(t *testing.T) {
	rows := []store.Row{rowWithRunID("aa", "r1"), rowWithRunID("bb", "r2")}
	q := quarantine.NewForTest(map[string]quarantine.Entry{
		"aa": {Hash: "aa", Reason: "r", Source: "local"},
		"bb": {Hash: "bb", Reason: "r", Source: "local"},
	})
	if _, _, ok := pushAggregate(rows, score.Options{MaxSpreadPct: 5, Quarantine: q}); ok {
		t.Fatal("pushAggregate reported a workload to publish when every indexed pass is quarantined")
	}
	if kept := filterQuarantined(rows, q); len(kept) != 0 {
		t.Fatalf("kept %d rows, want 0", len(kept))
	}
}

// seedPushStore records `hashes` as consecutive passes of one workload on
// devA/platA and returns the store path. Settings carry a resolution and a
// preset because push refuses to publish a row without both (see
// resolvePreset / NormalizeResolution) - a seed missing either would make the
// end-to-end test below skip the workload for a reason that has nothing to do
// with what it is testing.
func seedPushStore(t *testing.T, dir string, hashes []string) string {
	t.Helper()
	p := filepath.Join(dir, "index.sqlite")
	st, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	for i, h := range hashes {
		if err := st.RecordRun(bundle.Manifest{
			RunID: fmt.Sprintf("run-%d", i+1), DeviceID: "devA", PlatformID: "platA",
			Workload: "alien-isolation", Pass: i + 1, BundleHash: h,
			CaptureSource: "benchmark", CaptureTool: "mangohud",
			Primed: true, CacheWarmed: true,
			Settings: map[string]string{"resolution": "3840x2160", "preset": "Ultra"},
		}, metrics.Metrics{FrameCount: 100, FPSAvg: 100, FPS1PercentLow: 90}); err != nil {
			t.Fatal(err)
		}
	}
	return p
}

// seedPushQuarantine writes one exclusion entry into quarantine.d beside the
// store - the directory push defaults to when --quarantine is absent, so this
// exercises that default rather than a path the test hands it.
func seedPushQuarantine(t *testing.T, storePath, hash, reason string) {
	t.Helper()
	dir := filepath.Join(filepath.Dir(storePath), "quarantine.d")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf("hash: %s\nreason: %q\nrecorded: \"2026-08-08\"\nby: test\n", hash, reason)
	if err := os.WriteFile(filepath.Join(dir, hash+".yaml"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestPushDryRunReportsQuarantineInWhatItPublishes drives the REAL publish
// path - runPush itself, over a seeded store, with --dry-run standing in for
// the network - and asserts on the payload push actually builds.
//
// Every other test in this file asserts on filterQuarantined's return value.
// That is exactly how the defect this covers survived review: push filtered
// the rows and then handed the filtered slice to score.Aggregate_, so the
// aggregate had nothing left to exclude, reported no exclusion in its
// invalid_reason, and no test ever looked at the aggregate to notice.
//
// Three indexed passes with one quarantined, against a plan demanding three,
// is the corpus from the verified failure: it leaves two passes, which clears
// score.minPasses but not the plan's floor, so the aggregate is invalid for a
// reason that MUST distinguish "you never captured enough" from "you captured
// enough, some were excluded".
func TestPushDryRunReportsQuarantineInWhatItPublishes(t *testing.T) {
	dir := t.TempDir()
	hashes := []string{strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64)}
	storePath := seedPushStore(t, dir, hashes)
	seedPushQuarantine(t, storePath, hashes[0], "box collision 2026-08-05")

	planPath := filepath.Join(dir, "plan.yaml")
	if err := os.WriteFile(planPath, []byte(
		"name: t\npasses: 3\nmax_spread_pct: 50\nworkloads: [alien-isolation]\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	stdout, stderr := capturePushOutput(t, func() {
		runPush([]string{
			"--store", storePath, "--device", "devA", "--platform", "platA",
			"--plan", planPath, "--proton", "native", "--dry-run",
		})
	})

	// The reason is the whole point. couchrig.Aggregate has no field for it,
	// so push warns it to stderr; without the parenthetical an operator reads
	// "capture another pass" when the actual answer is "review the exclusion".
	if !strings.Contains(stderr, "2 of 3 required passes (1 excluded by quarantine)") {
		t.Errorf("push never reported the quarantine exclusion in the aggregate's reason.\nstderr:\n%s", stderr)
	}
	if !strings.Contains(stderr, "1 of 3 indexed passes excluded by quarantine") {
		t.Errorf("push emitted no warning for a PARTIAL exclusion (only the all-quarantined case used to warn).\nstderr:\n%s", stderr)
	}

	var payload couchrig.Payload
	if err := json.Unmarshal([]byte(stdout), &payload); err != nil {
		t.Fatalf("dry-run payload is not valid JSON: %v\nstdout:\n%s", err, stdout)
	}
	agg, ok := payload.Profile.Aggregates["alien-isolation"]
	if !ok {
		t.Fatalf("no aggregate for alien-isolation in the payload: %s", stdout)
	}
	if agg.Valid {
		t.Error("aggregate published as valid: 2 surviving passes do not meet the plan's 3")
	}
	if len(agg.BundleHashes) != 2 {
		t.Errorf("bundle_hashes = %v, want the 2 surviving passes", agg.BundleHashes)
	}
	for _, h := range agg.BundleHashes {
		if h == hashes[0] {
			t.Errorf("the quarantined bundle %s is still among the published hashes %v", hashes[0], agg.BundleHashes)
		}
	}
	// Provenance is the other half: the representative manifest must come from
	// a surviving pass, or a contaminated run gets published as the run that
	// produced a clean figure.
	if len(payload.Manifests) != 1 {
		t.Fatalf("manifests = %d, want 1", len(payload.Manifests))
	}
	if payload.Manifests[0].RunID != "run-2" || payload.Manifests[0].BundleHash != hashes[1] {
		t.Errorf("published manifest = %s/%s, want the first NON-quarantined pass (run-2/%s)",
			payload.Manifests[0].RunID, payload.Manifests[0].BundleHash, hashes[1])
	}
}

// A workload with nothing left after quarantine must be skipped by the real
// command too - and since it was the only workload, push must refuse outright
// rather than post an empty payload.
func TestPushDryRunRefusesWhenEveryPassIsQuarantined(t *testing.T) {
	dir := t.TempDir()
	hashes := []string{strings.Repeat("a", 64), strings.Repeat("b", 64)}
	storePath := seedPushStore(t, dir, hashes)
	for _, h := range hashes {
		seedPushQuarantine(t, storePath, h, "box collision 2026-08-05")
	}

	// runPush calls fatal() -> os.Exit(1) on "nothing to push", which would
	// take the test binary down with it, so the aggregate-building step is
	// driven directly here instead. It is the same function runPush calls, and
	// the assertion is the same one: nothing to publish, so nothing published.
	st, err := store.Open(storePath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	// seedPushStore gives every row the same settings, so this is a single
	// population - SelectRuns with an empty filter is unambiguous.
	rows, _, err := st.SelectRuns("devA", "platA", "alien-isolation", store.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	q, err := quarantine.Load(filepath.Join(dir, "quarantine.d"))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, ok := pushAggregate(rows, score.Options{MaxSpreadPct: 50, RequiredPasses: 3, Quarantine: q}); ok {
		t.Fatal("pushAggregate reported something to publish when all 2 indexed passes are quarantined")
	}
}

// seedTwoPopulationsForPush indexes two comparable populations of
// alien-isolation on dev/plat: 3 warm 4K passes and 3 warm 1440p passes -
// the same shape as the corpus on the real device (21 passes across
// resolutions and cache states) that motivated pass identity. It is used to
// pin that a SelectRuns call narrowed to one resolution returns ONLY rows
// from that resolution, never a mix.
func seedTwoPopulationsForPush(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, res := range []string{"3840x2160", "2560x1440"} {
		for i := 0; i < 3; i++ {
			n++
			if err := st.RecordRun(bundle.Manifest{
				RunID: fmt.Sprintf("run-%d", n), DeviceID: "dev", PlatformID: "plat",
				Workload: "alien-isolation", Pass: i + 1, BundleHash: fmt.Sprintf("%064d", n),
				CaptureSource: "benchmark", CaptureTool: "mangohud",
				Primed: true, CacheWarmed: true,
				Settings: map[string]string{"resolution": res, "preset": "Ultra"},
			}, metrics.Metrics{FrameCount: 100, FPSAvg: 100, FPS1PercentLow: 90}); err != nil {
				t.Fatal(err)
			}
		}
	}
	return st
}

// seedMixedAndCleanStore indexes two workloads on dev/plat: alien-isolation
// with TWO comparable populations (4K and 1440p, both warm and primed - a
// corpus store.SelectRuns cannot narrow without a --plan constraint), and
// 7zip with exactly one. It returns the store PATH, not an open *store.Store,
// because runPush opens the store itself via --store.
//
// This is the fixture for TestPushSkipsAmbiguousWorkloadAndPublishesTheRest:
// alien-isolation must be skipped with an ambiguity warning while 7zip, which
// has nothing ambiguous about it, still gets published.
func seedMixedAndCleanStore(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "index.sqlite")
	st, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	n := 0
	for _, res := range []string{"3840x2160", "2560x1440"} {
		for i := 0; i < 3; i++ {
			n++
			if err := st.RecordRun(bundle.Manifest{
				RunID: fmt.Sprintf("alien-run-%d", n), DeviceID: "dev", PlatformID: "plat",
				Workload: "alien-isolation", Pass: i + 1, BundleHash: fmt.Sprintf("a%063d", n),
				CaptureSource: "benchmark", CaptureTool: "mangohud",
				Primed: true, CacheWarmed: true,
				Settings: map[string]string{"resolution": res, "preset": "Ultra"},
			}, metrics.Metrics{FrameCount: 100, FPSAvg: 100, FPS1PercentLow: 90}); err != nil {
				t.Fatal(err)
			}
		}
	}
	for i := 0; i < 3; i++ {
		if err := st.RecordRun(bundle.Manifest{
			RunID: fmt.Sprintf("7zip-run-%d", i+1), DeviceID: "dev", PlatformID: "plat",
			Workload: "7zip", Pass: i + 1, BundleHash: fmt.Sprintf("b%063d", i+1),
			CaptureSource: "benchmark", CaptureTool: "mangohud",
			Primed: true, CacheWarmed: true,
			Settings: map[string]string{"resolution": "3840x2160", "preset": "Ultra"},
		}, metrics.Metrics{FrameCount: 100, FPSAvg: 100, FPS1PercentLow: 90}); err != nil {
			t.Fatal(err)
		}
	}
	return p
}

// The representative manifest push publishes is only honest if every row it
// stands for shares its settings. Before pass identity (rows[0].Manifest off
// an unfiltered RunsFor slice) this was a coin flip across a mixed pool -
// alien-isolation on the real device has 21 passes across two resolutions,
// and a push could label a 4K+1440p-averaged figure with whichever row
// happened to sort first. Pin it here so it cannot silently return.
func TestPushRepresentativeManifestSharesSettingsWithEveryRow(t *testing.T) {
	st := seedTwoPopulationsForPush(t)
	defer st.Close()

	rows, _, err := st.SelectRuns("dev", "plat", "alien-isolation",
		store.Filter{Settings: map[string]string{"resolution": "3840x2160"}})
	if err != nil {
		t.Fatalf("SelectRuns: %v", err)
	}
	rep := rows[0].Manifest
	for _, r := range rows {
		if r.Manifest.Settings["resolution"] != rep.Settings["resolution"] {
			t.Fatalf("row %s has resolution %q but the representative claims %q",
				r.Manifest.RunID, r.Manifest.Settings["resolution"], rep.Settings["resolution"])
		}
	}
	if rep.Settings["resolution"] != "3840x2160" {
		t.Errorf("representative resolution = %q", rep.Settings["resolution"])
	}
}

// One ambiguous workload must not stop the others publishing. This is the
// carried-forward gap from Task 3's review: AmbiguousPopulationError handling
// at the push call site was untested, so it must cover both that the
// unambiguous workload (7zip) still gets published, and that the warning
// names the ambiguous one AND how to pin it.
func TestPushSkipsAmbiguousWorkloadAndPublishesTheRest(t *testing.T) {
	storePath := seedMixedAndCleanStore(t)
	stdout, stderr := capturePushOutput(t, func() {
		runPush([]string{
			"--store", storePath,
			"--workloads", "alien-isolation,7zip",
			"--dry-run",
			"--device", "dev", "--platform", "plat",
		})
	})
	out := stdout + stderr

	if !strings.Contains(out, "alien-isolation") || !strings.Contains(out, "populations") {
		t.Errorf("want a skip warning naming the ambiguous workload and its populations:\n%s", out)
	}
	if !strings.Contains(out, "--plan") {
		t.Errorf("the warning must tell the operator how to pin it:\n%s", out)
	}
	if !strings.Contains(out, "7zip") {
		t.Errorf("the unambiguous workload must still be published:\n%s", out)
	}
	// The ambiguous workload must be ABSENT from what was actually published,
	// not merely warned about - a warning beside a published figure would be
	// exactly the mislabelling this whole change exists to stop.
	var payload couchrig.Payload
	if err := json.Unmarshal([]byte(stdout), &payload); err != nil {
		t.Fatalf("dry-run payload is not valid JSON: %v\nstdout:\n%s", err, stdout)
	}
	if _, ok := payload.Profile.Aggregates["alien-isolation"]; ok {
		t.Errorf("alien-isolation was published despite being ambiguous:\n%s", stdout)
	}
	if _, ok := payload.Profile.Aggregates["7zip"]; !ok {
		t.Errorf("7zip was not published:\n%s", stdout)
	}
}

// TestPushBaselineAmbiguousWorkloadOmitsRigIndexAndPublishesRest is Task 6b's
// test: the gap Task 6's per-workload skip loop did NOT close, because
// profile.Build - called separately, before that loop, only to compute
// rig_index - treated an ambiguous population as fatal and reached fatal()'s
// os.Exit before the loop ever ran. An operator pushing
// "alien-isolation,7zip" with alien-isolation's population unpinned would
// have lost 7zip's perfectly good figure too, with no explanation.
//
// This drives runPush with --baseline set (the only path that calls
// profile.Build at all) over seedMixedAndCleanStore's fixture: alien-isolation
// has two comparable populations, 7zip has one. It asserts three things a
// smaller fix could get one of and still be wrong:
//   - 7zip still publishes (an ambiguous BASELINE computation must not take
//     an unrelated, unambiguous workload down with it)
//   - rig_index is ABSENT from the payload, not zero and not present anyway -
//     couchrig.Profile.RigIndex is a *float64 for exactly this reason (see
//     couchrig.go), so "the operator ran with --baseline" must not be
//     confused with "rigbench could compute one"
//   - the warning names the ambiguous workload AND tells the operator how to
//     fix it (--plan), because an omission nobody is told about is as
//     dishonest as a fabricated number
func TestPushBaselineAmbiguousWorkloadOmitsRigIndexAndPublishesRest(t *testing.T) {
	storePath := seedMixedAndCleanStore(t)
	// The baseline is the same device/platform as the device under test.
	// That is enough to reach the ambiguity: Build selects the device-side
	// population before it ever looks at the baseline, so alien-isolation's
	// two populations trip AmbiguousPopulationError regardless of what the
	// baseline names. A self-baseline keeps the fixture to one store rather
	// than inventing a second device this test does not otherwise need.
	stdout, stderr := capturePushOutput(t, func() {
		runPush([]string{
			"--store", storePath,
			"--workloads", "alien-isolation,7zip",
			"--baseline", "dev", "--baseline-platform", "plat",
			"--dry-run",
			"--device", "dev", "--platform", "plat",
		})
	})
	out := stdout + stderr

	if !strings.Contains(out, "alien-isolation") {
		t.Errorf("want the rig_index warning to name the ambiguous workload:\n%s", out)
	}
	if !strings.Contains(out, "rig_index") {
		t.Errorf("want the warning to say rig_index is what's being omitted, not just that something went wrong:\n%s", out)
	}
	if !strings.Contains(out, "--plan") {
		t.Errorf("the warning must tell the operator how to pin it:\n%s", out)
	}

	var payload couchrig.Payload
	if err := json.Unmarshal([]byte(stdout), &payload); err != nil {
		t.Fatalf("dry-run payload is not valid JSON: %v\nstdout:\n%s", err, stdout)
	}
	if payload.Profile.RigIndex != nil {
		t.Errorf("rig_index = %v, want absent - one workload's population was never chosen, so a composite across all of them is not honest",
			*payload.Profile.RigIndex)
	}
	if _, ok := payload.Profile.Aggregates["alien-isolation"]; ok {
		t.Errorf("alien-isolation was published despite being ambiguous:\n%s", stdout)
	}
	if _, ok := payload.Profile.Aggregates["7zip"]; !ok {
		t.Errorf("7zip must still publish: an ambiguous rig_index computation must not silence an unrelated, unambiguous workload:\n%s", stdout)
	}
}

// seedUnambiguousDeviceAmbiguousBaseline is
// TestPushBaselineOnlyAmbiguousStillWarnsAndPublishes's fixture: unlike
// seedMixedAndCleanStore (which makes the DEVICE side ambiguous),
// device "dev"/"plat" has exactly ONE population of alien-isolation, while
// baseline device "ref"/"plat" - a genuinely different device, not a
// self-baseline - has TWO. This is the shape item 4's fix targets: an
// ambiguity found only on the baseline side must still be distinguishable
// (in the warning text) from one found on the device side, and must not stop
// the device's own unambiguous figure from publishing.
func seedUnambiguousDeviceAmbiguousBaseline(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "index.sqlite")
	st, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	add := func(dev, prefix, res string, n int) {
		for i := 0; i < n; i++ {
			if err := st.RecordRun(bundle.Manifest{
				RunID: fmt.Sprintf("%s-%s-%d", dev, prefix, i), DeviceID: dev, PlatformID: "plat",
				Workload: "alien-isolation", Pass: i + 1, BundleHash: fmt.Sprintf("%s%062d", prefix, i),
				CaptureSource: "benchmark", CaptureTool: "mangohud",
				Primed: true, CacheWarmed: true,
				Settings: map[string]string{"resolution": res, "preset": "Ultra"},
			}, metrics.Metrics{FrameCount: 100, FPSAvg: 100, FPS1PercentLow: 90}); err != nil {
				t.Fatal(err)
			}
		}
	}
	add("dev", "d4k", "3840x2160", 3)
	add("ref", "r4k", "3840x2160", 3)
	add("ref", "rhd", "2560x1440", 3)
	return p
}

// TestPushBaselineOnlyAmbiguousStillWarnsAndPublishes is item 4's push-level
// regression test: this drives runPush's actual --baseline flag against a
// baseline device that is a DIFFERENT device from --device (unlike
// TestPushBaselineAmbiguousWorkloadOmitsRigIndexAndPublishesRest's
// self-baseline fixture, where the ambiguity is really on the device side
// and the baseline never gets far enough to matter). It exercises the
// errors.As at push.go:199 against the wrapped baseline error directly:
// if that match ever broke, this would not warn and skip - it would call
// fatal() and os.Exit(1), a hard regression from "warn and omit rig_index"
// to "abort the whole push".
func TestPushBaselineOnlyAmbiguousStillWarnsAndPublishes(t *testing.T) {
	storePath := seedUnambiguousDeviceAmbiguousBaseline(t)
	stdout, stderr := capturePushOutput(t, func() {
		runPush([]string{
			"--store", storePath,
			"--workloads", "alien-isolation",
			"--baseline", "ref", "--baseline-platform", "plat",
			"--dry-run",
			"--device", "dev", "--platform", "plat",
		})
	})
	out := stdout + stderr

	if !strings.Contains(out, "rig_index") {
		t.Errorf("want the warning to say rig_index is what's being omitted:\n%s", out)
	}
	if !strings.Contains(out, "baseline ref/plat") {
		t.Errorf("want the warning to name the baseline (ref/plat) specifically, not read identically to a "+
			"device-under-test ambiguity - that is the whole point of item 4's wrap:\n%s", out)
	}

	var payload couchrig.Payload
	if err := json.Unmarshal([]byte(stdout), &payload); err != nil {
		t.Fatalf("dry-run payload is not valid JSON: %v\nstdout:\n%s", err, stdout)
	}
	if payload.Profile.RigIndex != nil {
		t.Errorf("rig_index = %v, want absent - the baseline population was never chosen", *payload.Profile.RigIndex)
	}
	if _, ok := payload.Profile.Aggregates["alien-isolation"]; !ok {
		t.Errorf("alien-isolation must still publish: only the BASELINE computation was ambiguous, "+
			"and the device's own population is unambiguous:\n%s", stdout)
	}
}

// capturePushOutput runs fn with os.Stdout and os.Stderr replaced by pipes and
// returns what it wrote to each. push prints its dry-run payload to stdout and
// every warning to stderr, and both are assertions here.
//
// The pipes are drained CONCURRENTLY rather than after fn returns: a pipe
// holds a fixed amount (64KiB on Linux and macOS) and blocks the writer once
// full, so reading only afterwards would deadlock the moment a payload grew
// past it - a test that hangs instead of failing.
func capturePushOutput(t *testing.T, fn func()) (string, string) {
	t.Helper()
	outR, outW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	errR, errW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	oldOut, oldErr := os.Stdout, os.Stderr
	os.Stdout, os.Stderr = outW, errW

	outC, errC := make(chan string, 1), make(chan string, 1)
	for _, p := range []struct {
		r *os.File
		c chan string
	}{{outR, outC}, {errR, errC}} {
		go func(r *os.File, c chan string) {
			b, _ := io.ReadAll(r)
			c <- string(b)
		}(p.r, p.c)
	}

	defer func() {
		_ = outW.Close()
		_ = errW.Close()
		os.Stdout, os.Stderr = oldOut, oldErr
	}()
	fn()
	_ = outW.Close()
	_ = errW.Close()
	os.Stdout, os.Stderr = oldOut, oldErr
	return <-outC, <-errC
}
