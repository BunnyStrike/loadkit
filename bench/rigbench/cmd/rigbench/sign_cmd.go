package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/bunnystrike/rigbench/internal/bundle"
)

func defaultKeyPath() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return "signing.key"
	}
	return filepath.Join(home, ".rigbench", "signing.key")
}

// runKeygen generates an Ed25519 keypair, writes the base64 seed to --out (0600,
// refusing to overwrite), and prints the base64 public key to stdout.
func runKeygen(args []string) int {
	fs := flag.NewFlagSet("keygen", flag.ContinueOnError)
	out := fs.String("out", defaultKeyPath(), "path to write the private signing key (base64 seed)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if _, err := os.Stat(*out); err == nil {
		fmt.Fprintf(os.Stderr, "rigbench: refusing to overwrite existing key %s\n", *out)
		return 1
	} else if !errors.Is(err, os.ErrNotExist) {
		fmt.Fprintf(os.Stderr, "rigbench: checking %s: %v\n", *out, err)
		return 1
	}
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench:", err)
		return 1
	}
	if err := os.MkdirAll(filepath.Dir(*out), 0o700); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench:", err)
		return 1
	}
	seedB64 := base64.StdEncoding.EncodeToString(priv.Seed())
	if err := os.WriteFile(*out, []byte(seedB64+"\n"), 0o600); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench:", err)
		return 1
	}
	pubB64 := base64.StdEncoding.EncodeToString(pub)
	fmt.Printf("private key written to %s (keep it secret)\n", *out)
	fmt.Printf("public key (share as RIGBENCH_TRUSTED_PUBKEY): %s\n", pubB64)
	return 0
}

// verifyStatus formats the status line for a bundle that already passed bundle.Verify.
// When bundle.TrustedKey is set, the fingerprint shown is the TRUSTED key's (the key the
// signature was checked against), never the sidecar's embedded, unauthenticated public_key —
// bundle.Verify never consults SealSidecar.PublicKey, so printing that field's fingerprint in
// the "verified" case would show an attacker-controlled value even though nothing was actually
// authenticated against it.
func verifyStatus(dir string) (line, warn string) {
	s, _ := bundle.ReadSeal(dir)
	switch {
	case s.Signature == nil:
		line = fmt.Sprintf("%s: intact (unsigned)", dir)
		if bundle.TrustedKey != nil {
			warn = fmt.Sprintf("rigbench: WARNING %s is UNSIGNED but a trusted key is configured — a signature may have been stripped", dir)
		}
		return line, warn
	case bundle.TrustedKey != nil:
		return fmt.Sprintf("%s: intact (signed, verified %s)", dir, bundle.Fingerprint(bundle.TrustedKey)), ""
	default:
		fp := "?"
		if s.PublicKey != nil {
			if pub, err := bundle.ParsePublicKeyBase64(*s.PublicKey); err == nil {
				fp = bundle.Fingerprint(pub)
			}
		}
		return fmt.Sprintf("%s: intact (signed, unverified)", dir),
			fmt.Sprintf("rigbench: WARNING %s is signed by %s but UNVERIFIED — set RIGBENCH_TRUSTED_PUBKEY to enforce", dir, fp)
	}
}

// runSign signs an already-sealed bundle with the key from --key or $RIGBENCH_SIGNING_KEY.
func runSign(args []string) int {
	fs := flag.NewFlagSet("sign", flag.ContinueOnError)
	keyPath := fs.String("key", "", "path to the signing key file; if empty, $RIGBENCH_SIGNING_KEY")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() < 1 {
		fmt.Fprintln(os.Stderr, "usage: rigbench sign [--key <path>] <bundle-dir>")
		return 2
	}
	kp := *keyPath
	if kp == "" {
		kp = os.Getenv("RIGBENCH_SIGNING_KEY")
	}
	if kp == "" {
		fmt.Fprintln(os.Stderr, "rigbench: no signing key: pass --key or set $RIGBENCH_SIGNING_KEY")
		return 1
	}
	seed, err := os.ReadFile(kp)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench: read signing key:", err)
		return 1
	}
	priv, err := bundle.ParsePrivateKeyBase64(string(seed))
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench:", err)
		return 1
	}
	dir := fs.Arg(0)
	if err := bundle.Sign(dir, priv); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench:", err)
		return 1
	}
	fmt.Printf("%s: signed by %s\n", dir, bundle.Fingerprint(priv.Public().(ed25519.PublicKey)))
	return 0
}
