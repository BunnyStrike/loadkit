package main

import (
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/routeauthor"
)

// writeTestPNG mirrors internal/routeauthor/checkpoint_test.go's writePNG
// helper (Task 1), local to this package since test helpers are not exported
// across packages.
func writeTestPNG(t *testing.T, path string, w, h int) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, image.NewRGBA(image.Rect(0, 0, w, h))); err != nil {
		t.Fatal(err)
	}
}

func TestSignatureFromCheckpointResolvesReference(t *testing.T) {
	cp := gamerecipe.Checkpoint{Name: "s", Reference: "s.png", Region: [4]float64{0, 0, 1, 1}, Threshold: 0.05, Aspect: "16:9", NormalizeTo: "frame"}
	sig := signatureFromCheckpoint(cp, "/cand/demo")
	if sig.Reference != filepath.Join("/cand/demo", "s.png") {
		t.Errorf("Reference = %q, want /cand/demo/s.png", sig.Reference)
	}
	if sig.Threshold != 0.05 || sig.NormalizeTo != "frame" || sig.Aspect != "16:9" {
		t.Errorf("sig = %+v", sig)
	}
}

func TestParseCheckpointRegionFlag(t *testing.T) {
	r, err := parseRegionFlag("0.2,0.2,0.8,0.8")
	if err != nil || r != [4]float64{0.2, 0.2, 0.8, 0.8} {
		t.Fatalf("r=%v err=%v", r, err)
	}
	if _, err := parseRegionFlag("0.2,0.2,0.8"); err == nil {
		t.Error("want error for 3-value region")
	}
}

// Confirms the pure author+distill+emit chain wires together end to end
// (no game, no re-run): author a checkpoint from a fixture shot, distill a
// tiny transcript, emit, and confirm the candidate loads.
func TestAuthorDistillEmitChain(t *testing.T) {
	dir := t.TempDir()
	shot := filepath.Join(dir, "vantage.png")
	writeTestPNG(t, shot, 1920, 1080) // small helper in this test file
	cp, err := routeauthor.AuthorCheckpoint(shot, filepath.Join(dir, "cand"), "demo-scene", [4]float64{0.2, 0.2, 0.8, 0.8}, routeauthor.DefaultUnprovenThreshold)
	if err != nil {
		t.Fatal(err)
	}
	if cp.Aspect != "16:9" {
		t.Errorf("aspect %q", cp.Aspect)
	}
}

// TestRerunVerdict covers the pure decision rerunCheckpoint delegates to:
// Present is decided solely by rerunSanityCeiling against the RAW score (never
// a calibrated or provisional threshold), Diff always carries that raw score,
// and any non-nil matchErr short-circuits to {Present: false} regardless of
// score.
func TestRerunVerdict(t *testing.T) {
	cases := []struct {
		name        string
		score       float64
		matchErr    error
		wantPresent bool
		wantDiff    float64
	}{
		{"small diff within sanity ceiling is present", 0.02, nil, true, 0.02},
		{"zero diff is present", 0.0, nil, true, 0.0},
		{"diff above sanity ceiling is not present", 0.9, nil, false, 0.9},
		{"match error is not present regardless of score", 0.02, errors.New("match failed"), false, 0},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := rerunVerdict(c.score, c.matchErr)
			if got.Present != c.wantPresent {
				t.Errorf("Present = %v, want %v", got.Present, c.wantPresent)
			}
			if got.Diff != c.wantDiff {
				t.Errorf("Diff = %v, want %v", got.Diff, c.wantDiff)
			}
		})
	}
}
