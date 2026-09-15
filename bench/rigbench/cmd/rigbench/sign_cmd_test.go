package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
)

func TestRunKeygenWritesKeyAndPrintsPubkey(t *testing.T) {
	out := filepath.Join(t.TempDir(), "signing.key")
	if code := runKeygen([]string{"--out", out}); code != 0 {
		t.Fatalf("runKeygen exit %d", code)
	}
	seed, err := os.ReadFile(out)
	if err != nil {
		t.Fatalf("key file not written: %v", err)
	}
	if _, err := bundle.ParsePrivateKeyBase64(string(seed)); err != nil {
		t.Fatalf("written key not parseable: %v", err)
	}
	// Refuses to overwrite.
	if code := runKeygen([]string{"--out", out}); code == 0 {
		t.Fatal("runKeygen must refuse to overwrite an existing key")
	}
}

func TestRunSignSignsBundle(t *testing.T) {
	// Make a sealed bundle.
	dir := t.TempDir()
	w, _ := bundle.New(dir)
	w.SetManifest(bundle.Manifest{RunID: "r1", DeviceID: "d1", PlatformID: "p1", Workload: "wl"})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}
	// Make a key file.
	keyPath := filepath.Join(t.TempDir(), "k.key")
	if code := runKeygen([]string{"--out", keyPath}); code != 0 {
		t.Fatal("keygen failed")
	}
	if code := runSign([]string{"--key", keyPath, dir}); code != 0 {
		t.Fatalf("runSign exit %d", code)
	}
	s, err := bundle.ReadSeal(dir)
	if err != nil {
		t.Fatal(err)
	}
	if s.Signature == nil {
		t.Fatal("runSign did not sign the bundle")
	}
}
