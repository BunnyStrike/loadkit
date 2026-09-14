package collect

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func mkResult(t *testing.T, root, name string, when time.Time) string {
	t.Helper()
	d := filepath.Join(root, name)
	os.MkdirAll(d, 0o755)
	for _, f := range []string{"frames.csv", "summary.json"} {
		p := filepath.Join(d, f)
		os.WriteFile(p, []byte("x"), 0o644)
		os.Chtimes(p, when, when)
	}
	os.Chtimes(d, when, when)
	return d
}

func TestNewestPicksTheLatestAfterStart(t *testing.T) {
	root := t.TempDir()
	base := time.Now()
	mkResult(t, root, "benchmark_old", base.Add(-time.Hour))
	want := mkResult(t, root, "benchmark_new", base.Add(time.Minute))

	r, err := Newest(root, base)
	if err != nil {
		t.Fatal(err)
	}
	if r.Dir != want {
		t.Errorf("Dir = %s, want %s", r.Dir, want)
	}
	if filepath.Base(r.FramesCSV) != "frames.csv" || filepath.Base(r.SummaryJSON) != "summary.json" {
		t.Errorf("result files = %s, %s", r.FramesCSV, r.SummaryJSON)
	}
}

func TestNewestIgnoresResultsBeforeStart(t *testing.T) {
	root := t.TempDir()
	start := time.Now()
	mkResult(t, root, "benchmark_stale", start.Add(-time.Minute)) // before start
	if _, err := Newest(root, start); err == nil {
		t.Fatal("Newest() = nil error, but the only result predates the pass start; must not return a stale result")
	}
}

func TestNewestRejectsIncompleteResult(t *testing.T) {
	root := t.TempDir()
	start := time.Now()
	d := filepath.Join(root, "benchmark_partial")
	os.MkdirAll(d, 0o755)
	os.WriteFile(filepath.Join(d, "frames.csv"), []byte("x"), 0o644) // no summary.json
	os.Chtimes(d, start.Add(time.Minute), start.Add(time.Minute))
	if _, err := Newest(root, start); err == nil {
		t.Fatal("Newest() = nil for a result dir missing summary.json; an incomplete result must not be used")
	}
}

func TestNewestMatch(t *testing.T) {
	dir := t.TempDir()
	start := time.Now()
	// An old file (before start) must be ignored; a fresh match returned.
	old := filepath.Join(dir, "OUTPUT_old.TXT")
	os.WriteFile(old, []byte("x"), 0o644)
	os.Chtimes(old, start.Add(-time.Hour), start.Add(-time.Hour))

	if _, err := NewestMatch(dir, "OUTPUT*.TXT", start); err == nil {
		t.Error("NewestMatch returned a stale (pre-start) file")
	}

	fresh := filepath.Join(dir, "OUTPUT_new.TXT")
	os.WriteFile(fresh, []byte("y"), 0o644)
	got, err := NewestMatch(dir, "OUTPUT*.TXT", start)
	if err != nil {
		t.Fatal(err)
	}
	if got != fresh {
		t.Errorf("NewestMatch = %q, want %q", got, fresh)
	}

	// A non-matching fresh file is not returned.
	if _, err := NewestMatch(dir, "RESULT*.TXT", start); err == nil {
		t.Error("NewestMatch matched a glob with no files")
	}
}
