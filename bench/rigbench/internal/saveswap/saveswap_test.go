package saveswap

import (
	"os"
	"path/filepath"
	"testing"
)

// writeSave populates dir with a marker file so tests can prove WHICH saves are
// present (user vs curated) after a swap.
func writeSave(t *testing.T, dir, marker string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "slot0.save"), []byte(marker), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "sub", "nested.dat"), []byte(marker+"-nested"), 0o644); err != nil {
		t.Fatal(err)
	}
}

func readMarker(t *testing.T, dir string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, "slot0.save"))
	if err != nil {
		return ""
	}
	return string(b)
}

func setup(t *testing.T) (saveDir, curated string) {
	t.Helper()
	root := t.TempDir()
	saveDir = filepath.Join(root, "game", "saves")
	curated = filepath.Join(root, "curated")
	writeSave(t, saveDir, "USER")
	writeSave(t, curated, "BENCHMARK")
	return saveDir, curated
}

func TestInstallThenRestore(t *testing.T) {
	saveDir, curated := setup(t)
	s := New(saveDir)
	if err := s.Install(curated); err != nil {
		t.Fatal(err)
	}
	if !s.InEffect() {
		t.Fatal("InEffect should be true after Install")
	}
	if got := readMarker(t, saveDir); got != "BENCHMARK" {
		t.Errorf("after Install SaveDir marker = %q, want BENCHMARK", got)
	}
	if err := s.Restore(); err != nil {
		t.Fatal(err)
	}
	if s.InEffect() {
		t.Fatal("InEffect should be false after Restore")
	}
	if got := readMarker(t, saveDir); got != "USER" {
		t.Errorf("after Restore SaveDir marker = %q, want USER (user saves back)", got)
	}
	// nested user file must survive round-trip
	if b, _ := os.ReadFile(filepath.Join(saveDir, "sub", "nested.dat")); string(b) != "USER-nested" {
		t.Errorf("nested user file not restored: %q", b)
	}
}

// The whole point: a crash between Install and Restore must not lose user saves.
func TestCrashBetweenInstallAndRestoreIsRecovered(t *testing.T) {
	saveDir, curated := setup(t)
	s := New(saveDir)
	if err := s.Install(curated); err != nil {
		t.Fatal(err)
	}
	// ...process crashes here (no Restore)...
	// Next run constructs a fresh Swapper and calls Recover() first.
	if err := New(saveDir).Recover(); err != nil {
		t.Fatal(err)
	}
	if got := readMarker(t, saveDir); got != "USER" {
		t.Errorf("after crash+Recover marker = %q, want USER", got)
	}
}

// Simulate a crash MID-install: backup taken, SaveDir holds only a partial
// curated save. Recover must still return the user's saves.
func TestCrashMidInstallIsRecovered(t *testing.T) {
	saveDir, _ := setup(t)
	s := New(saveDir)
	// hand-simulate: user saves moved to backup, SaveDir partially written
	if err := os.Rename(saveDir, s.backup); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(saveDir, 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(saveDir, "half.tmp"), []byte("partial"), 0o644)
	if err := s.Recover(); err != nil {
		t.Fatal(err)
	}
	if got := readMarker(t, saveDir); got != "USER" {
		t.Errorf("after mid-install crash+Recover marker = %q, want USER", got)
	}
	if _, err := os.Stat(filepath.Join(saveDir, "half.tmp")); !os.IsNotExist(err) {
		t.Error("partial curated file must be gone after Recover")
	}
}

// A second Install must not stack (never a double backup that buries user saves).
func TestInstallDoesNotStack(t *testing.T) {
	saveDir, curated := setup(t)
	s := New(saveDir)
	if err := s.Install(curated); err != nil {
		t.Fatal(err)
	}
	if err := s.Install(curated); err != nil { // Recover-first must protect the user saves
		t.Fatal(err)
	}
	if err := s.Restore(); err != nil {
		t.Fatal(err)
	}
	if got := readMarker(t, saveDir); got != "USER" {
		t.Errorf("after double-Install+Restore marker = %q, want USER (never lost)", got)
	}
}

// Fresh install (no user saves): swap must leave the no-saves state after Restore.
func TestNoUserSavesRoundTrip(t *testing.T) {
	root := t.TempDir()
	saveDir := filepath.Join(root, "game", "saves") // does NOT exist
	curated := filepath.Join(root, "curated")
	writeSave(t, curated, "BENCHMARK")
	s := New(saveDir)
	if err := s.Install(curated); err != nil {
		t.Fatal(err)
	}
	if got := readMarker(t, saveDir); got != "BENCHMARK" {
		t.Errorf("marker = %q, want BENCHMARK", got)
	}
	if err := s.Restore(); err != nil {
		t.Fatal(err)
	}
	// benchmark save must be gone; SaveDir empty (no user content)
	if readMarker(t, saveDir) != "" {
		t.Error("no-user-saves state not restored (benchmark save left behind)")
	}
	if s.InEffect() {
		t.Error("swap should not be in effect after Restore")
	}
}

func TestRestoreIsIdempotent(t *testing.T) {
	saveDir, curated := setup(t)
	s := New(saveDir)
	_ = s.Install(curated)
	if err := s.Restore(); err != nil {
		t.Fatal(err)
	}
	if err := s.Restore(); err != nil { // second Restore is a no-op, not an error
		t.Fatalf("second Restore should be a no-op: %v", err)
	}
	if got := readMarker(t, saveDir); got != "USER" {
		t.Errorf("marker = %q, want USER", got)
	}
}

func TestCuratedMustBeDirectory(t *testing.T) {
	root := t.TempDir()
	saveDir := filepath.Join(root, "saves")
	writeSave(t, saveDir, "USER")
	curatedFile := filepath.Join(root, "curated.save")
	_ = os.WriteFile(curatedFile, []byte("x"), 0o644)
	s := New(saveDir)
	if err := s.Install(curatedFile); err == nil {
		t.Fatal("Install with a file curated save must error (want a dir snapshot)")
	}
	// and the user's saves must be intact after the failed install
	if err := s.Restore(); err != nil {
		t.Fatal(err)
	}
	if got := readMarker(t, saveDir); got != "USER" {
		t.Errorf("user saves must survive a failed install: marker=%q", got)
	}
}
