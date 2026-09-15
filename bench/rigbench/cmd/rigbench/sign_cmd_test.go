package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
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

// TestVerifyStatusUsesTrustedKeyNotEmbedded proves the fix for the "verify"
// status line's security bug: bundle.Verify checks a signature against
// bundle.TrustedKey and never consults the sidecar's embedded, unauthenticated
// public_key field — so the fingerprint verifyStatus prints in the "verified"
// case must come from TrustedKey, never from seal.json's public_key. An
// attacker who edits seal.json's public_key cannot make verifyStatus print a
// fingerprint that was never actually checked.
func TestVerifyStatusUsesTrustedKeyNotEmbedded(t *testing.T) {
	dir := t.TempDir()
	w, _ := bundle.New(dir)
	w.SetManifest(bundle.Manifest{RunID: "r1", DeviceID: "d1", PlatformID: "p1", Workload: "wl"})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}

	// Sign with key K.
	kPub, kPriv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := bundle.Sign(dir, kPriv); err != nil {
		t.Fatal(err)
	}

	// Tamper seal.json's public_key to a DIFFERENT key's base64 — this must
	// not affect bundle.Verify (the signature is over the manifest hash) and
	// must not affect the fingerprint verifyStatus reports.
	otherPub, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	sealPath := filepath.Join(dir, "seal.json")
	raw, err := os.ReadFile(sealPath)
	if err != nil {
		t.Fatal(err)
	}
	var seal map[string]any
	if err := json.Unmarshal(raw, &seal); err != nil {
		t.Fatal(err)
	}
	tamperedB64 := base64.StdEncoding.EncodeToString(otherPub)
	seal["public_key"] = tamperedB64
	tamperedRaw, err := json.Marshal(seal)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sealPath, tamperedRaw, 0o644); err != nil {
		t.Fatal(err)
	}

	if err := bundle.Verify(dir); err != nil {
		t.Fatalf("bundle.Verify should still pass after tampering public_key (signature is over the manifest hash): %v", err)
	}

	bundle.TrustedKey = kPub
	t.Cleanup(func() { bundle.TrustedKey = nil })

	line, warn := verifyStatus(dir)
	if warn != "" {
		t.Fatalf("expected no warning when TrustedKey is set, got %q", warn)
	}
	wantFP := bundle.Fingerprint(kPub)
	tamperedFP := bundle.Fingerprint(otherPub)
	if !strings.Contains(line, wantFP) {
		t.Fatalf("verifyStatus line %q does not contain trusted key fingerprint %q", line, wantFP)
	}
	if strings.Contains(line, tamperedFP) {
		t.Fatalf("verifyStatus line %q contains the tampered key's fingerprint %q — security bug", line, tamperedFP)
	}
}
