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
