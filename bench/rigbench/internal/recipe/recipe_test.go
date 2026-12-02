package recipe

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadReadsRecipeDir(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "demo.yaml"), []byte(`
id: demo
kind: synthetic
platforms:
  linux:
    command: ["./demo", "--run"]
    capture: none
    end: exit
    score_regex: 'Score: ([0-9.]+)'
    score_unit: samples_per_minute
`), 0o644)

	rs, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	r, ok := rs["demo"]
	if !ok {
		t.Fatalf("recipe demo not loaded, got %v", rs)
	}
	if r.Kind != "synthetic" {
		t.Errorf("Kind = %q", r.Kind)
	}
	if got := r.Platforms["linux"].Command; len(got) != 2 || got[0] != "./demo" {
		t.Errorf("Command = %v", got)
	}
}

func TestLoadRejectsRecipeWithNoPlatforms(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "bad.yaml"), []byte("id: bad\nkind: synthetic\n"), 0o644)
	if _, err := Load(dir); err == nil {
		t.Fatal("Load() = nil for a recipe with no platforms; it can never run")
	}
}

func TestExtractScore(t *testing.T) {
	tgt := Target{ScoreRegex: `Score: ([0-9.]+)`}
	got, ok := ExtractScore(tgt, "noise\nScore: 1234.5\nmore noise\n")
	if !ok || got != 1234.5 {
		t.Fatalf("ExtractScore = %v, %v; want 1234.5, true", got, ok)
	}
}

func TestExtractScoreMissingIsNotZero(t *testing.T) {
	tgt := Target{ScoreRegex: `Score: ([0-9.]+)`}
	if _, ok := ExtractScore(tgt, "the run crashed"); ok {
		t.Fatal("ExtractScore reported success on output with no score; a missing score must never become 0")
	}
}

// TestExtractScoreStripsANSI uses the real y-cruncher output captured on
// Device A (a Steam Machine), ESC bytes included. Without stripping, the
// \x1b[01;33m sequence sits between the colon and the digits and defeats a
// plain \s* - the exact failure this device turned up. See the findings log.
func TestExtractScoreStripsANSI(t *testing.T) {
	real := "\x1b[01;32mTotal Computation Time:     \x1b[01;33m0.608 seconds  ( 0.010 minutes )\x1b[01;37m\n" +
		"\x1b[01;32mStart-to-End Wall Time:     \x1b[01;33m0.672 seconds  ( 0.011 minutes )\x1b[01;37m\n"
	tgt := Target{ScoreRegex: `Total Computation Time:\s*([0-9.]+)`}
	got, ok := ExtractScore(tgt, real)
	if !ok || got != 0.608 {
		t.Fatalf("ExtractScore(real ANSI-coloured y-cruncher output) = %v, %v; want 0.608, true", got, ok)
	}
}

// TestExtractScorePlainOutputStillWorks guards against a stripANSI change
// that accidentally eats ordinary characters.
func TestExtractScorePlainOutputStillWorks(t *testing.T) {
	tgt := Target{ScoreRegex: `Total Computation Time:\s*([0-9.]+)`}
	got, ok := ExtractScore(tgt, "Total Computation Time:     0.608 seconds  ( 0.010 minutes )\n")
	if !ok || got != 0.608 {
		t.Fatalf("ExtractScore(plain output) = %v, %v; want 0.608, true", got, ok)
	}
}

func TestShippedRecipesAreValid(t *testing.T) {
	rs, err := Load("../../recipes")
	if err != nil {
		t.Fatalf("shipped recipes do not load: %v", err)
	}
	if len(rs) < 3 {
		t.Fatalf("loaded %d recipes, want at least the three P0 synthetics", len(rs))
	}
}
