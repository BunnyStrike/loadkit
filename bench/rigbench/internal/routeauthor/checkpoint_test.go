package routeauthor

import (
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func writePNG(t *testing.T, path string, w, h int) {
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

func TestAuthorCheckpointCopiesRefAndComputesAspect(t *testing.T) {
	dir := t.TempDir()
	shot := filepath.Join(dir, "src", "vantage.png")
	writePNG(t, shot, 3840, 2160)
	dest := filepath.Join(dir, "cand")
	cp, err := AuthorCheckpoint(shot, dest, "demo-scene", [4]float64{0.2, 0.2, 0.8, 0.8}, 0.05)
	if err != nil {
		t.Fatalf("AuthorCheckpoint: %v", err)
	}
	if cp.Name != "demo-scene" || cp.Reference != "demo-scene.png" {
		t.Errorf("cp = %+v", cp)
	}
	if cp.Aspect != "16:9" {
		t.Errorf("Aspect = %q, want 16:9", cp.Aspect)
	}
	if cp.NormalizeTo != "frame" || cp.Threshold != 0.05 {
		t.Errorf("cp = %+v", cp)
	}
	if cp.Region != [4]float64{0.2, 0.2, 0.8, 0.8} {
		t.Errorf("Region = %v", cp.Region)
	}
	// The reference file was actually copied into destDir.
	if _, err := os.Stat(filepath.Join(dest, "demo-scene.png")); err != nil {
		t.Errorf("reference png not copied: %v", err)
	}
}

func TestAuthorCheckpointRejectsBadRegion(t *testing.T) {
	dir := t.TempDir()
	shot := filepath.Join(dir, "s.png")
	writePNG(t, shot, 1920, 1080)
	if _, err := AuthorCheckpoint(shot, filepath.Join(dir, "c"), "x", [4]float64{0.9, 0, 0.2, 1}, 0.05); err == nil {
		t.Fatal("want error for x0>=x2 region")
	}
}
