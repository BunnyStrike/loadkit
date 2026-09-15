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

func TestSignMissingSidecar(t *testing.T) {
	dir := t.TempDir()
	priv, _ := newTestKey(t)
	err := Sign(dir, priv)
	if err == nil || !strings.Contains(err.Error(), "reseal") {
		t.Fatalf("want reseal error, got %v", err)
	}
}
