package couchrig

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// canonicalPayload is a fully-populated, representative upload payload — the exact
// shape couchrig ingests. It is the single source of truth for the Go↔TS wire
// golden (testdata/ingest.golden.json), consumed by couchrig's wire-parity test.
func canonicalPayload() Payload {
	low := 47.5
	rig := 123.4
	sbLow := 70.1
	share := 0.61
	return Payload{
		Profile: Profile{
			Aggregates: map[string]Aggregate{
				"metro-exodus": {FPSAvg: 62.34, FPS1PctLow: &low, BundleHashes: []string{"h1", "h2", "h3"}, Valid: true},
				"superbench": {FPSAvg: 88.2, FPS1PctLow: &sbLow, BundleHashes: []string{"s1", "s2", "s3"}, Valid: true,
					Zones: []Zone{
						{ID: "geometry", Name: "Geometry", Frames: 1500, AvgFPS: 91.3, Low1PctFPS: 70.1, P99FrametimeMs: 14.2, GPUShare: &share},
						{ID: "drawcalls", Name: "Draw calls", Frames: 1200, AvgFPS: 80.4, Low1PctFPS: 61.0, P99FrametimeMs: 16.9, GPUShare: nil},
					}},
			},
			RigIndex: &rig,
		},
		Platform: Platform{
			OS: "steamos", SteamOSVersion: "3.8.25", ProtonVersion: "10.1000-105", MesaVersion: "26.2.0-devel",
			SteamOSBuildID: "20260807.2", SteamOSBranch: "beta", GamescopeVer: "3.16.4", MangoHudVersion: "0.8.1", Session: "gamescope",
		},
		Manifests: []Manifest{{
			RunID: "run-1", Workload: "metro-exodus", BundleHash: "h1", SteamBuildID: "4940658",
			CaptureTool: "metro-exodus", CaptureSource: "benchmark", Scene: "12_valley_benchmark",
			Settings: Settings{Resolution: "1080p", Preset: "Extreme", Upscaling: "none"},
		}, {
			RunID: "run-sb-1", Workload: "superbench", BundleHash: "s1", SteamBuildID: "9f3c2a1",
			CaptureTool: "superbench/9f3c2a1", CaptureSource: "benchmark", Scene: "benchmark",
			Settings: Settings{Resolution: "1440p", Preset: "high", Upscaling: "none"},
		}},
	}
}

// TestIngestWireGoldenMatches pins the Go producer's wire shape. The couchrig
// consumer reads the same golden — the two are independent descriptions of one
// contract, and this is what stops them silently disagreeing.
//
// To intentionally update after a reviewed wire change:
//
//	UPDATE_FIXTURES=1 CGO_ENABLED=0 go test ./internal/couchrig/ -run TestIngestWireGoldenMatches
//
// then review `git diff` on the golden AND re-run couchrig's wire-parity test.
func TestIngestWireGoldenMatches(t *testing.T) {
	got, err := json.MarshalIndent(canonicalPayload(), "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join("testdata", "ingest.golden.json")

	if os.Getenv("UPDATE_FIXTURES") == "1" {
		if err := os.MkdirAll("testdata", 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, append(got, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}

	wantRaw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("no committed golden at %s: %v\n(re-run with UPDATE_FIXTURES=1 to create it, then review the diff)", path, err)
	}
	var want, gotAny any
	if err := json.Unmarshal(wantRaw, &want); err != nil {
		t.Fatalf("golden %s is not valid JSON: %v", path, err)
	}
	if err := json.Unmarshal(got, &gotAny); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(want, gotAny) {
		t.Fatalf("ingest wire drifted from %s — the Go producer and couchrig's TS consumer are two independent descriptions of this shape.\nRe-run with UPDATE_FIXTURES=1 if this is an intended, reviewed change, and re-run couchrig's wire-parity test.", path)
	}
}
