package schema_test

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/capture"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/profile"
	"github.com/bunnystrike/rigbench/internal/quarantine"
	"github.com/bunnystrike/rigbench/internal/schema"
	"github.com/bunnystrike/rigbench/internal/score"
	"github.com/bunnystrike/rigbench/internal/store"
)

func TestManifestStructValidatesAgainstSchema(t *testing.T) {
	m := bundle.Manifest{
		RunID: "r1", DeviceID: "d1", PlatformID: "p1", Workload: "blender", Pass: 1,
		Scenario: "early-game", Settings: map[string]string{"resolution": "2560x1440"}, SettingsHash: "abc",
		Primed: true, CacheWarmed: true, ShaderCacheState: "warmed",
		CaptureTool: "mangohud", CaptureVersion: "0.7.0", RigbenchVersion: "0.0.1-p0",
		CaptureSource: "runner",
		PowerSource:   "wall", StorageSource: "external", SteamBuildID: "123",
		StartedAt: "2026-07-21T10:00:00Z", Notes: "test manifest",
		Files:      map[string]string{"frames.csv": "deadbeef"},
		BundleHash: "cafebabe",
	}
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.ValidateManifest(b); err != nil {
		t.Fatalf("schema.ValidateManifest() = %v, want nil - the struct and schema must not drift", err)
	}
}

// TestManifestMissingBundleHashIsRejected supplies every OTHER required field
// so bundle_hash's absence is provably the sole cause of rejection - a
// document missing five of six required fields would fail even if
// bundle_hash were (wrongly) dropped from the schema's "required" array,
// which would defeat the point of this test.
func TestManifestMissingBundleHashIsRejected(t *testing.T) {
	if err := schema.ValidateManifest([]byte(`{
		"run_id":"r1","device_id":"d1","platform_id":"p1","workload":"w1",
		"rigbench_version":"0.0.1-p0"
	}`)); err == nil {
		t.Fatal("schema.ValidateManifest() = nil for a manifest with every required field except bundle_hash; spec §B4 forbids it")
	}
}

// TestManifestWhitespaceOnlyBundleHashIsRejected proves minLength alone isn't
// enough to enforce spec §B4's "traceable to sealed evidence" rule - a
// whitespace-only bundle_hash satisfies minLength:1 but names no real
// evidence. The schema's bundle_hash pattern (requiring at least one
// non-whitespace character) is what actually closes that gap.
func TestManifestWhitespaceOnlyBundleHashIsRejected(t *testing.T) {
	if err := schema.ValidateManifest([]byte(`{
		"run_id":"r1","device_id":"d1","platform_id":"p1","workload":"w1",
		"bundle_hash":"   ","rigbench_version":"0.0.1-p0"
	}`)); err == nil {
		t.Fatal("schema.ValidateManifest() = nil for a manifest with a whitespace-only bundle_hash; spec §B4 forbids it")
	}
}

func TestMetricsStructValidatesAgainstSchema(t *testing.T) {
	m := metrics.Compute(capture.Trace{Frames: []capture.Frame{
		{TimeMs: 0, FrametimeMs: 16.6}, {TimeMs: 16.6, FrametimeMs: 16.6},
	}})
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.ValidateMetrics(b); err != nil {
		t.Fatalf("schema.ValidateMetrics() = %v, want nil", err)
	}
}

func TestPowerSourceEnumIsEnforced(t *testing.T) {
	if err := schema.ValidateManifest([]byte(`{
		"run_id":"r","device_id":"d","platform_id":"p","workload":"w",
		"bundle_hash":"h","rigbench_version":"v","power_source":"vibes"
	}`)); err == nil {
		t.Fatal("power_source=vibes accepted; the enum exists so wall and gpu-only can never be conflated")
	}
}

// TestManifestRejectsUnknownProperty proves the schema is actually closed
// (additionalProperties: false), not just documented as closed. Without this,
// a Go struct could gain a field tomorrow, json.Marshal would emit it,
// ValidateManifest would pass anyway, and the drift test would keep reporting
// success while silently losing a field a consumer needs - the exact failure
// this schema-closure change exists to prevent.
func TestManifestRejectsUnknownProperty(t *testing.T) {
	m := bundle.Manifest{
		RunID: "r1", DeviceID: "d1", PlatformID: "p1", Workload: "blender", Pass: 1,
		Scenario: "early-game", Settings: map[string]string{"resolution": "2560x1440"}, SettingsHash: "abc",
		Primed: true, CacheWarmed: true, ShaderCacheState: "warmed",
		CaptureTool: "mangohud", CaptureVersion: "0.7.0", RigbenchVersion: "0.0.1-p0",
		CaptureSource: "runner",
		PowerSource:   "wall", StorageSource: "external", SteamBuildID: "123",
		StartedAt: "2026-07-21T10:00:00Z", Notes: "test manifest",
		Files:      map[string]string{"frames.csv": "deadbeef"},
		BundleHash: "cafebabe",
	}
	doc := structWithUnknownField(t, m)
	if err := schema.ValidateManifest(doc); err == nil {
		t.Fatal("schema.ValidateManifest() = nil for a document with an unknown property; additionalProperties:false should reject it")
	}
}

// TestMetricsRejectsUnknownProperty is the metrics-schema counterpart of
// TestManifestRejectsUnknownProperty - see that test's comment.
func TestMetricsRejectsUnknownProperty(t *testing.T) {
	m := metrics.Compute(capture.Trace{Frames: []capture.Frame{
		{TimeMs: 0, FrametimeMs: 16.6}, {TimeMs: 16.6, FrametimeMs: 16.6},
	}})
	doc := structWithUnknownField(t, m)
	if err := schema.ValidateMetrics(doc); err == nil {
		t.Fatal("schema.ValidateMetrics() = nil for a document with an unknown property; additionalProperties:false should reject it")
	}
}

// samplePofile builds a Profile shaped like what profile.Build actually
// produces, so the schema/struct drift tests below exercise the real field
// set (including score.Aggregate's NativeScoreUnit) rather than a hand-picked
// subset.
func sampleProfile() profile.Profile {
	return profile.Profile{
		DeviceID: "d1", PlatformID: "p1",
		BaselineDeviceID: "base", BaselinePlatformID: "p1",
		Aggregates: map[string]score.Aggregate{
			"blender": {
				Workload: "blender", NPasses: 3, FPSAvg: 0, FPS1PercentLow: 0, PacingMs: 1,
				NativeScore: 120, NativeScoreUnit: "samples_per_minute",
				SpreadPct: 1.2, BundleHashes: []string{"h1", "h2", "h3"}, Valid: true,
			},
		},
		Axes:        score.Axes{Raster: 100, Pacing: 100, Efficiency: 0},
		RigIndex:    100,
		ScoreModel:  score.ModelVersion,
		PowerSource: "wall",
	}
}

func TestProfileStructValidatesAgainstSchema(t *testing.T) {
	b, err := json.Marshal(sampleProfile())
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.ValidateProfile(b); err != nil {
		t.Fatalf("schema.ValidateProfile() = %v, want nil - the struct and schema must not drift", err)
	}
}

// TestProfileRejectsUnknownProperty is the profile-schema counterpart of
// TestManifestRejectsUnknownProperty - see that test's comment.
func TestProfileRejectsUnknownProperty(t *testing.T) {
	doc := structWithUnknownField(t, sampleProfile())
	if err := schema.ValidateProfile(doc); err == nil {
		t.Fatal("schema.ValidateProfile() = nil for a document with an unknown property; additionalProperties:false should reject it")
	}
}

// TestProfileMissingBaselineIsRejected proves the schema itself, not just
// Build's runtime check, refuses a profile that doesn't name its baseline -
// a score without one is meaningless (spec §B3).
func TestProfileMissingBaselineIsRejected(t *testing.T) {
	p := sampleProfile()
	p.BaselineDeviceID = ""
	b, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.ValidateProfile(b); err == nil {
		t.Fatal("schema.ValidateProfile() = nil for a profile with an empty baseline_device_id; spec §B3 forbids it")
	}
}

// TestProfileAcceptsFullyQuarantinedAggregate proves the schema can represent
// the honest "everything was excluded" result: n_passes: 0, no bundle
// hashes, and a non-empty excluded list. Before this test the schema pinned
// n_passes to minimum:1 and bundle_hashes to minItems:1, and had no
// "excluded" property at all (additionalProperties:false rejected it
// outright) - so score.Aggregate_ could legitimately produce this exact
// shape (see internal/score/aggregate.go's "no passes (all N excluded by
// quarantine)" path) and ValidateProfile would refuse to publish it.
//
// The aggregate is built through score.Aggregate_ itself, not a hand-written
// struct literal, deliberately: a literal only tests whatever fields the
// test author remembered to set, but Aggregate_ is what production code
// actually calls, so this exercises the real marshaled shape - including
// bundle_hashes, which Aggregate_ must emit as [] rather than Go's nil-slice
// default (nil marshals to JSON null, which fails the schema's "array"
// type). Without a test pinning this shape, the schema and Aggregate_'s
// actual output could drift apart again the next time either changes.
func TestProfileAcceptsFullyQuarantinedAggregate(t *testing.T) {
	rows := []store.Row{
		{Manifest: bundle.Manifest{Workload: "blender", BundleHash: "h1", Primed: true, CacheWarmed: true}},
		{Manifest: bundle.Manifest{Workload: "blender", BundleHash: "h2", Primed: true, CacheWarmed: true}},
		{Manifest: bundle.Manifest{Workload: "blender", BundleHash: "h3", Primed: true, CacheWarmed: true}},
	}
	q := quarantine.NewForTest(map[string]quarantine.Entry{
		"h1": {Hash: "h1", Reason: "box collision", Source: "local"},
		"h2": {Hash: "h2", Reason: "box collision", Source: "local"},
		"h3": {Hash: "h3", Reason: "box collision", Source: "local"},
	})
	agg := score.Aggregate_(rows, score.Options{MaxSpreadPct: 5, Quarantine: q})
	if agg.NPasses != 0 || len(agg.Excluded) != 3 {
		t.Fatalf("test setup: NPasses=%d Excluded=%d, want 0 and 3 - fixture must actually exercise the all-excluded path", agg.NPasses, len(agg.Excluded))
	}

	p := sampleProfile()
	p.Aggregates["blender"] = agg

	b, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.ValidateProfile(b); err != nil {
		t.Fatalf("schema.ValidateProfile() = %v, want nil - a fully-quarantined workload is a legitimate, honest result", err)
	}
}

// TestProfileRejectsValidAggregateBelowThePassFloor is the other half of
// TestProfileAcceptsFullyQuarantinedAggregate. Making room for the honest
// "everything was excluded" shape meant relaxing n_passes to minimum: 0 and
// bundle_hashes to minItems: 0 - and relaxing them UNCONDITIONALLY would have
// removed a backstop while adding one: the published contract would no longer
// forbid `valid: true` with one pass, or with no bundle hashes at all. That is
// the exact shape score.minPasses exists to reject ("a consistency claim with
// nothing to be consistent WITH is manufactured") and the exact shape "no
// number without a bundle hash" forbids, so it must stay unrepresentable for
// the consumers reading this schema rather than only unproducible by this
// repo's own code.
func TestProfileRejectsValidAggregateBelowThePassFloor(t *testing.T) {
	for _, tc := range []struct {
		name string
		agg  score.Aggregate
	}{
		{"one pass", score.Aggregate{
			Workload: "blender", NPasses: 1, PacingMs: 1, SpreadPct: 0,
			BundleHashes: []string{"h1"}, Valid: true,
		}},
		{"no bundle hashes", score.Aggregate{
			Workload: "blender", NPasses: 2, PacingMs: 1, SpreadPct: 0,
			BundleHashes: []string{}, Valid: true,
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := sampleProfile()
			p.Aggregates["blender"] = tc.agg
			b, err := json.Marshal(p)
			if err != nil {
				t.Fatal(err)
			}
			if err := schema.ValidateProfile(b); err == nil {
				t.Fatalf("schema.ValidateProfile() = nil for a valid:true aggregate with %s; the floor must hold wherever valid is claimed", tc.name)
			}
		})
	}
}

// The same shapes must still VALIDATE when valid is false - that is the
// fully-quarantined and short-of-passes reporting this branch exists to make
// publishable. A conditional that rejected them too would have swapped one
// over-strict contract for another.
func TestProfileAcceptsShortAggregateWhenItIsNotClaimedValid(t *testing.T) {
	p := sampleProfile()
	p.Aggregates["blender"] = score.Aggregate{
		Workload: "blender", NPasses: 1, PacingMs: 1, SpreadPct: 0,
		BundleHashes:  []string{"h1"},
		Valid:         false,
		InvalidReason: "1 of 2 minimum passes: spread is undefined below 2 passes",
	}
	b, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.ValidateProfile(b); err != nil {
		t.Fatalf("schema.ValidateProfile() = %v, want nil - an aggregate that admits it is invalid is a legitimate document", err)
	}
}

// structWithUnknownField marshals v, then splices in a synthetic property no
// struct field produces, simulating a Go struct that gained a field the
// schema doesn't know about yet.
func structWithUnknownField(t *testing.T, v interface{}) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]interface{}
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	m["totally_unknown_field_xyz"] = "surprise"
	out, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// TestSchemaCopiesMatch guards against the canonical schema (internal/schema/v1,
// where go:embed reads) and the repo-root mirror (schema/v1, what external
// consumers read) silently diverging. `make schema-sync` keeps them in sync
// before every build target, but `make test` doesn't depend on it, so a
// hand-edited canonical file committed without running `make build` would
// leave a stale root copy that nothing else catches - there is no CI here to
// notice either.
func TestSchemaCopiesMatch(t *testing.T) {
	for _, name := range []string{"manifest.schema.json", "metrics.schema.json", "profile.schema.json", "record.schema.json"} {
		canonical, err := os.ReadFile("v1/" + name)
		if err != nil {
			t.Fatalf("read canonical %s: %v", name, err)
		}
		mirror, err := os.ReadFile("../../schema/v1/" + name)
		if err != nil {
			t.Fatalf("read mirror %s: %v", name, err)
		}
		if string(canonical) != string(mirror) {
			t.Fatalf("internal/schema/v1/%s and schema/v1/%s have diverged; run `make schema-sync`", name, name)
		}
	}
}
