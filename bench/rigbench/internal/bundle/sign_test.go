package bundle

import (
	"crypto/ed25519"
	"encoding/base64"
	"strings"
	"testing"
)

func newTestKey(t *testing.T) (ed25519.PrivateKey, string) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	return priv, base64.StdEncoding.EncodeToString(pub)
}

func TestParseKeyRoundTrip(t *testing.T) {
	_, priv, _ := ed25519.GenerateKey(nil)
	seedB64 := base64.StdEncoding.EncodeToString(priv.Seed())
	got, err := ParsePrivateKeyBase64(seedB64)
	if err != nil {
		t.Fatal(err)
	}
	if !got.Equal(priv) {
		t.Fatal("private key did not round-trip")
	}
	pubB64 := base64.StdEncoding.EncodeToString(priv.Public().(ed25519.PublicKey))
	if _, err := ParsePublicKeyBase64(pubB64); err != nil {
		t.Fatalf("ParsePublicKeyBase64: %v", err)
	}
}

func TestParsePublicKeyRejectsWrongLength(t *testing.T) {
	if _, err := ParsePublicKeyBase64(base64.StdEncoding.EncodeToString([]byte("short"))); err == nil {
		t.Fatal("expected error for wrong-length public key")
	}
}

func TestSignPopulatesSidecarAndVerifies(t *testing.T) {
	dir := sealTestBundle(t) // helper from seal_test.go
	priv, _ := newTestKey(t)
	if err := Sign(dir, priv); err != nil {
		t.Fatalf("Sign: %v", err)
	}
	s, err := ReadSeal(dir)
	if err != nil {
		t.Fatal(err)
	}
	if s.Signature == nil || s.PublicKey == nil {
		t.Fatal("Sign must populate signature and public_key")
	}
	sig, err := base64.StdEncoding.DecodeString(*s.Signature)
	if err != nil {
		t.Fatal(err)
	}
	if !ed25519.Verify(priv.Public().(ed25519.PublicKey), []byte(s.ManifestSHA256), sig) {
		t.Fatal("signature does not verify over manifest_sha256")
	}
	// Sign must not disturb the payload/manifest — structural Verify (no TrustedKey) still passes.
	if err := Verify(dir); err != nil {
		t.Fatalf("Verify after Sign (no trusted key): %v", err)
	}
}

func TestSignRejectsShortKey(t *testing.T) {
	dir := sealTestBundle(t)
	if err := Sign(dir, ed25519.PrivateKey("short")); err == nil {
		t.Fatal("expected error for malformed (wrong-length) private key, got nil")
	}
}

func TestSignMissingSidecar(t *testing.T) {
	dir := t.TempDir()
	priv, _ := newTestKey(t)
	err := Sign(dir, priv)
	if err == nil || !strings.Contains(err.Error(), "reseal") {
		t.Fatalf("want reseal error, got %v", err)
	}
}

func TestVerifyEnforcesSignatureAgainstTrustedKey(t *testing.T) {
	dir := sealTestBundle(t)
	priv, _ := newTestKey(t)
	if err := Sign(dir, priv); err != nil {
		t.Fatal(err)
	}
	trusted := priv.Public().(ed25519.PublicKey)

	// Correct trusted key → passes.
	TrustedKey = trusted
	t.Cleanup(func() { TrustedKey = nil })
	if err := Verify(dir); err != nil {
		t.Fatalf("Verify with correct trusted key: %v", err)
	}

	// Wrong trusted key → fails.
	otherPriv, _ := newTestKey(t)
	TrustedKey = otherPriv.Public().(ed25519.PublicKey)
	err := Verify(dir)
	if err == nil || !strings.Contains(err.Error(), "signature verification failed") {
		t.Fatalf("want signature verification failed, got %v", err)
	}

	// No trusted key → not enforced (signature present but unverified).
	TrustedKey = nil
	if err := Verify(dir); err != nil {
		t.Fatalf("Verify with no trusted key must not fail on a signature: %v", err)
	}
}

func TestSealAutoSignsWhenKeyConfigured(t *testing.T) {
	priv, _ := newTestKey(t)
	SigningKey = priv
	t.Cleanup(func() { SigningKey = nil })

	dir := t.TempDir()
	w, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	w.SetManifest(Manifest{RunID: "r1", DeviceID: "d1", PlatformID: "p1", Workload: "wl"})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}
	s, err := ReadSeal(dir)
	if err != nil {
		t.Fatal(err)
	}
	if s.Signature == nil {
		t.Fatal("Seal must auto-sign when SigningKey is set")
	}
	TrustedKey = priv.Public().(ed25519.PublicKey)
	t.Cleanup(func() { TrustedKey = nil })
	if err := Verify(dir); err != nil {
		t.Fatalf("auto-signed bundle failed Verify with matching trusted key: %v", err)
	}
}
