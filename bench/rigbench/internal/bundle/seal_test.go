package bundle

import (
	"errors"
	"os"
	"path/filepath"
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
