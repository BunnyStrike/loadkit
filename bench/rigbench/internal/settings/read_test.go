package settings

import (
	"os"
	"path/filepath"
	"testing"
)

func TestReadKeyValueParsesPairs(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "cfg.txt")
	body := "[Display]\r\nResolution = 3840x2160\r\nUpscaler=FSR3\r\n\r\n# comment line\r\nFrameGeneration = On\r\n"
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := ReadKeyValue(p)
	if err != nil {
		t.Fatalf("ReadKeyValue: %v", err)
	}
	if got["Resolution"] != "3840x2160" {
		t.Errorf("Resolution = %q, want 3840x2160", got["Resolution"])
	}
	if got["Upscaler"] != "FSR3" {
		t.Errorf("Upscaler = %q, want FSR3", got["Upscaler"])
	}
	if got["FrameGeneration"] != "On" {
		t.Errorf("FrameGeneration = %q, want On", got["FrameGeneration"])
	}
	if _, ok := got["[Display]"]; ok {
		t.Error("section header must not be a key")
	}
	if _, ok := got["# comment line"]; ok {
		t.Error("comment/no-'=' line must not be a key")
	}
}

func TestReadKeyValueMissingFile(t *testing.T) {
	if _, err := ReadKeyValue(filepath.Join(t.TempDir(), "nope.txt")); err == nil {
		t.Fatal("want error for missing file, got nil")
	}
}

func TestReadKeyValueRealFixture(t *testing.T) {
	// Test the real fixture file with lone-CR line endings.
	const fixture = "testdata/ai-benchmark-template.txt"
	got, err := ReadKeyValue(fixture)
	if err != nil {
		t.Fatalf("ReadKeyValue: %v", err)
	}
	// The fixture should have many settings.
	if len(got) < 5 {
		t.Errorf("got %d settings, want > 5", len(got))
	}
	// Spot-check several known keys from the fixture.
	if got["Depth of Field"] != "On" {
		t.Errorf("Depth of Field = %q, want On", got["Depth of Field"])
	}
	if got["Level of Detail"] != "Ultra" {
		t.Errorf("Level of Detail = %q, want Ultra", got["Level of Detail"])
	}
	if got["Full Screen"] != "Windowed" {
		t.Errorf("Full Screen = %q, want Windowed", got["Full Screen"])
	}
	if got["Particles"] != "Ultra" {
		t.Errorf("Particles = %q, want Ultra", got["Particles"])
	}
	if got["Field Of View"] != "47" {
		t.Errorf("Field Of View = %q, want 47", got["Field Of View"])
	}
}
