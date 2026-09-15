// Package bundle: seal.go — the byte-exact integrity sidecar.
//
// The bundle hash used to be recomputed at Verify time by re-marshaling the
// current Manifest struct. Adding a manifest field (e.g. CaptureSource, which
// lacks omitempty) changed the marshaled bytes and broke every previously
// sealed bundle's hash. The sidecar removes that fragility: it records the
// sha256 of manifest.json's exact on-disk bytes, so integrity no longer depends
// on the in-memory struct shape.
package bundle

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

const sealFileName = "seal.json"

// SealSidecar pins the exact on-disk bytes of manifest.json. Signature is
// reserved for HMAC signing (a later slice) and stays nil until then.
type SealSidecar struct {
	Schema         string  `json:"schema"`               // "seal/v1"
	ManifestSHA256 string  `json:"manifest_sha256"`      // hex sha256 of manifest.json's raw bytes
	Signature      *string `json:"signature"`            // base64 Ed25519 sig over manifest_sha256; nil = unsigned
	PublicKey      *string `json:"public_key,omitempty"` // base64 signing pubkey (fingerprint/hint; NOT trust)
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// writeSeal records the sidecar for the exact manifestBytes just written to disk.
func writeSeal(dir string, manifestBytes []byte) error {
	s := SealSidecar{Schema: "seal/v1", ManifestSHA256: sha256Hex(manifestBytes)}
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, sealFileName), b, 0o644)
}

// readSeal reads the sidecar; the error wraps os.ErrNotExist when it is absent
// (an un-migrated, pre-sidecar bundle).
func readSeal(dir string) (SealSidecar, error) {
	var s SealSidecar
	b, err := os.ReadFile(filepath.Join(dir, sealFileName))
	if err != nil {
		return s, err
	}
	return s, json.Unmarshal(b, &s)
}

// Reseal writes seal.json for a pre-sidecar bundle from the manifest's current
// on-disk bytes, WITHOUT modifying manifest.json or any payload file. It refuses
// unless every payload file still matches manifest.Files, so a tampered bundle
// can never be quietly re-sealed. Idempotent.
func Reseal(dir string) error {
	m, err := Open(dir)
	if err != nil {
		return err
	}
	files, err := hashDir(dir)
	if err != nil {
		return err
	}
	if len(files) != len(m.Files) {
		return fmt.Errorf("reseal %s: file count changed (%d recorded, %d present) — refusing", dir, len(m.Files), len(files))
	}
	for name, want := range m.Files {
		if files[name] != want {
			return fmt.Errorf("reseal %s: %s hash mismatch — refusing to reseal tampered content", dir, name)
		}
	}
	raw, err := os.ReadFile(filepath.Join(dir, manifestName))
	if err != nil {
		return err
	}
	return writeSeal(dir, raw)
}

// ReadSeal reads the sidecar (for callers outside the package, e.g. the CLI
// status line). The error wraps os.ErrNotExist when seal.json is absent.
func ReadSeal(dir string) (SealSidecar, error) { return readSeal(dir) }
