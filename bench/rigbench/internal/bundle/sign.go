// Package bundle: sign.go — Ed25519 signing of the seal.json sidecar.
//
// A signature proves who signed the exact manifest bytes; TRUST (is this key
// authorised) is a separate decision made against TrustedKey, never the key
// embedded in the bundle. See docs/superpowers/specs/2026-09-14-rigbench-ed25519-signing-design.md.
package bundle

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// SigningKey, when non-nil, makes Seal sign the bundle after sealing. Set once
// by the CLI from RIGBENCH_SIGNING_KEY; this package never reads the env itself.
var SigningKey ed25519.PrivateKey

// TrustedKey, when non-nil, is the public key Verify checks a present signature
// against. Set once by the CLI from RIGBENCH_TRUSTED_PUBKEY. nil = a signature is
// reported but not enforced.
var TrustedKey ed25519.PublicKey

// ParsePrivateKeyBase64 parses a base64 32-byte Ed25519 seed into a private key.
func ParsePrivateKeyBase64(seedB64 string) (ed25519.PrivateKey, error) {
	seed, err := base64.StdEncoding.DecodeString(strings.TrimSpace(seedB64))
	if err != nil {
		return nil, fmt.Errorf("bundle: bad private key base64: %w", err)
	}
	if len(seed) != ed25519.SeedSize {
		return nil, fmt.Errorf("bundle: private key seed must be %d bytes, got %d", ed25519.SeedSize, len(seed))
	}
	return ed25519.NewKeyFromSeed(seed), nil
}

// ParsePublicKeyBase64 parses a base64 32-byte Ed25519 public key.
func ParsePublicKeyBase64(b64 string) (ed25519.PublicKey, error) {
	b, err := base64.StdEncoding.DecodeString(strings.TrimSpace(b64))
	if err != nil {
		return nil, fmt.Errorf("bundle: bad public key base64: %w", err)
	}
	if len(b) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("bundle: public key must be %d bytes, got %d", ed25519.PublicKeySize, len(b))
	}
	return ed25519.PublicKey(b), nil
}

// Fingerprint is a short human id for a public key: first 8 bytes of sha256(pub), hex.
func Fingerprint(pub ed25519.PublicKey) string {
	sum := sha256.Sum256(pub)
	return hex.EncodeToString(sum[:8])
}

// Sign signs an already-sealed bundle: it signs the sidecar's manifest_sha256
// with priv and records the base64 signature + public key in seal.json. It never
// touches manifest.json or payload bytes. Idempotent (re-sign overwrites).
func Sign(dir string, priv ed25519.PrivateKey) error {
	if len(priv) != ed25519.PrivateKeySize {
		return fmt.Errorf("bundle: signing key must be %d bytes, got %d", ed25519.PrivateKeySize, len(priv))
	}
	s, err := readSeal(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("bundle %s: no seal.json (pre-sidecar bundle); run: rigbench reseal %s", dir, dir)
		}
		return err
	}
	sig := ed25519.Sign(priv, []byte(s.ManifestSHA256))
	sigB64 := base64.StdEncoding.EncodeToString(sig)
	pubB64 := base64.StdEncoding.EncodeToString(priv.Public().(ed25519.PublicKey))
	s.Signature = &sigB64
	s.PublicKey = &pubB64
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, sealFileName), b, 0o644)
}
