package bundle

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSHA256HexKnownVector(t *testing.T) {
	// sha256 of the empty input is a fixed, well-known digest.
	if got := sha256Hex(nil); got != "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" {
		t.Fatalf("sha256Hex(nil) = %s", got)
	}
}

func TestWriteAndReadSealRoundTrips(t *testing.T) {
	dir := t.TempDir()
	manifestBytes := []byte(`{"run_id":"r1"}`)
	if err := writeSeal(dir, manifestBytes); err != nil {
		t.Fatalf("writeSeal: %v", err)
	}
	s, err := readSeal(dir)
	if err != nil {
		t.Fatalf("readSeal: %v", err)
	}
	if s.Schema != "seal/v1" {
		t.Errorf("schema = %q, want seal/v1", s.Schema)
	}
	if s.ManifestSHA256 != sha256Hex(manifestBytes) {
		t.Errorf("manifest_sha256 = %q, want %q", s.ManifestSHA256, sha256Hex(manifestBytes))
	}
	if s.Signature != nil {
		t.Errorf("signature = %v, want nil (reserved for HMAC)", *s.Signature)
	}
	if _, err := os.Stat(filepath.Join(dir, sealFileName)); err != nil {
		t.Errorf("seal.json not written: %v", err)
	}
}

func TestReadSealMissingIsNotExist(t *testing.T) {
	_, err := readSeal(t.TempDir())
	if !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("readSeal on empty dir: want os.ErrNotExist, got %v", err)
	}
}

func TestSealWritesSidecarMatchingManifestBytes(t *testing.T) {
	dir := t.TempDir()
	w, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	w.SetManifest(Manifest{RunID: "r1", DeviceID: "d1", PlatformID: "p1", Workload: "wl"})
	if _, err := w.Seal(); err != nil {
		t.Fatalf("Seal: %v", err)
	}

	manifestBytes, err := os.ReadFile(filepath.Join(dir, manifestName))
	if err != nil {
		t.Fatal(err)
	}
	s, err := readSeal(dir)
	if err != nil {
		t.Fatalf("readSeal after Seal: %v", err)
	}
	if s.ManifestSHA256 != sha256Hex(manifestBytes) {
		t.Errorf("sidecar hash %q != sha256 of manifest.json bytes %q", s.ManifestSHA256, sha256Hex(manifestBytes))
	}
}

func TestSealDoesNotHashSidecarAsPayload(t *testing.T) {
	dir := t.TempDir()
	w, _ := New(dir)
	w.SetManifest(Manifest{RunID: "r1", DeviceID: "d1", PlatformID: "p1", Workload: "wl"})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}
	m, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := m.Files[sealFileName]; ok {
		t.Errorf("manifest.Files must not include %s", sealFileName)
	}

	// hashDir run AFTER seal.json exists must skip it (the invariant under test).
	files, err := hashDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := files[sealFileName]; ok {
		t.Errorf("hashDir must skip %s once it exists on disk", sealFileName)
	}
}

func TestVerifyPassesWithSidecar(t *testing.T) {
	dir := sealTestBundle(t) // helper: New+SetManifest+Add one file+Seal
	if err := Verify(dir); err != nil {
		t.Fatalf("Verify on freshly sealed bundle: %v", err)
	}
}

func TestVerifyDetectsManifestByteTamper(t *testing.T) {
	dir := sealTestBundle(t)
	// Flip a byte in manifest.json without touching the sidecar.
	p := filepath.Join(dir, manifestName)
	b, _ := os.ReadFile(p)
	b = append(b, ' ') // trailing space changes the bytes, not the parsed struct
	if err := os.WriteFile(p, b, 0o644); err != nil {
		t.Fatal(err)
	}
	err := Verify(dir)
	if err == nil || !strings.Contains(err.Error(), "manifest hash mismatch") {
		t.Fatalf("want manifest hash mismatch, got %v", err)
	}
}

func TestVerifyFailsWithoutSidecar(t *testing.T) {
	dir := sealTestBundle(t)
	if err := os.Remove(filepath.Join(dir, sealFileName)); err != nil {
		t.Fatal(err)
	}
	err := Verify(dir)
	if err == nil || !strings.Contains(err.Error(), "reseal") {
		t.Fatalf("want an error naming reseal, got %v", err)
	}
}

func TestResealMigratesPreSidecarBundle(t *testing.T) {
	dir := sealTestBundle(t)
	// Simulate a pre-sidecar bundle: the sidecar simply doesn't exist yet.
	if err := os.Remove(filepath.Join(dir, sealFileName)); err != nil {
		t.Fatal(err)
	}
	if err := Verify(dir); err == nil {
		t.Fatal("precondition: Verify should fail without a sidecar")
	}
	if err := Reseal(dir); err != nil {
		t.Fatalf("Reseal: %v", err)
	}
	if err := Verify(dir); err != nil {
		t.Fatalf("Verify after Reseal: %v", err)
	}
}

func TestResealRefusesTamperedPayload(t *testing.T) {
	dir := sealTestBundle(t)
	os.Remove(filepath.Join(dir, sealFileName))
	// Corrupt a payload file that manifest.Files still vouches for.
	if err := os.WriteFile(filepath.Join(dir, "frames.csv"), []byte("tampered\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Reseal(dir); err == nil {
		t.Fatal("Reseal must refuse a bundle whose payload no longer matches manifest.Files")
	}
	if _, err := os.Stat(filepath.Join(dir, sealFileName)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("Reseal must not write a sidecar when it refuses")
	}
}

func sealTestBundle(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	w, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Add("frames.csv", strings.NewReader("frame,fps\n1,60\n")); err != nil {
		t.Fatal(err)
	}
	w.SetManifest(Manifest{RunID: "r1", DeviceID: "d1", PlatformID: "p1", Workload: "wl"})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}
	return dir
}
