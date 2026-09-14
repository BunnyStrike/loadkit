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
	"os"
	"path/filepath"
)

const sealFileName = "seal.json"

// SealSidecar pins the exact on-disk bytes of manifest.json. Signature is
// reserved for HMAC signing (a later slice) and stays nil until then.
type SealSidecar struct {
	Schema         string  `json:"schema"`          // "seal/v1"
	ManifestSHA256 string  `json:"manifest_sha256"` // hex sha256 of manifest.json's raw bytes
	Signature      *string `json:"signature"`       // reserved for HMAC; nil for now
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
