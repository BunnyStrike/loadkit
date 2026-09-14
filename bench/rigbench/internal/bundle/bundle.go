// Package bundle writes and verifies sealed evidence directories. A number that
// cannot be traced to a bundle hash may never be published (spec §B4).
package bundle

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/bunnystrike/rigbench/internal/version"
)

const manifestName = "manifest.json"

// Writer accumulates files into a bundle directory and seals it.
type Writer struct {
	dir      string
	manifest Manifest
}

// New creates the bundle directory.
func New(dir string) (*Writer, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	return &Writer{dir: dir}, nil
}

// Add copies r into the bundle under name.
func (w *Writer) Add(name string, r io.Reader) error {
	if strings.ContainsAny(name, "/\\:\n") {
		return fmt.Errorf("bundle: invalid file name %q: must not contain '/', '\\\\', ':', or a newline", name)
	}
	f, err := os.Create(filepath.Join(w.dir, name))
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = io.Copy(f, r)
	return err
}

// SetManifest records run metadata. Seal fills in Files, BundleHash and version.
func (w *Writer) SetManifest(m Manifest) { w.manifest = m }

// Seal hashes every file, then hashes the manifest itself (with BundleHash
// blank) so the recorded hash transitively covers both the file contents and
// the manifest's own claims - not just the raw bytes. See manifestHash.
func (w *Writer) Seal() (string, error) {
	files, err := hashDir(w.dir)
	if err != nil {
		return "", err
	}
	w.manifest.Files = files
	w.manifest.RigbenchVersion = version.Full()

	hash, err := manifestHash(w.manifest)
	if err != nil {
		return "", err
	}
	w.manifest.BundleHash = hash

	b, err := json.MarshalIndent(w.manifest, "", "  ")
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(w.dir, manifestName), b, 0o644); err != nil {
		return "", err
	}
	if err := writeSeal(w.dir, b); err != nil {
		return "", err
	}
	return w.manifest.BundleHash, nil
}

// Open reads a sealed bundle's manifest.
func Open(dir string) (Manifest, error) {
	var m Manifest
	b, err := os.ReadFile(filepath.Join(dir, manifestName))
	if err != nil {
		return m, err
	}
	err = json.Unmarshal(b, &m)
	return m, err
}

// Verify recomputes every file hash and compares against the manifest, then
// recomputes the manifest hash and compares against the recorded BundleHash -
// so tampering with either the raw files or the manifest's own claims (e.g.
// Primed, Settings, PowerSource) is detected.
func Verify(dir string) error {
	m, err := Open(dir)
	if err != nil {
		return err
	}
	files, err := hashDir(dir)
	if err != nil {
		return err
	}
	if len(files) != len(m.Files) {
		return fmt.Errorf("bundle %s: file count changed (%d recorded, %d present)", dir, len(m.Files), len(files))
	}
	for name, want := range m.Files {
		got, ok := files[name]
		if !ok {
			return fmt.Errorf("bundle %s: %s missing", dir, name)
		}
		if got != want {
			return fmt.Errorf("bundle %s: %s hash mismatch", dir, name)
		}
	}

	recorded := m.BundleHash
	want, err := manifestHash(m)
	if err != nil {
		return err
	}
	if want != recorded {
		return fmt.Errorf("bundle %s: bundle hash mismatch", dir)
	}
	return nil
}

// manifestHash computes the bundle hash over the manifest's own JSON
// representation, with BundleHash blanked out first. Because Files is
// populated by the time this is called, the result transitively covers both
// the raw file contents and every semantic field in the manifest (Settings,
// Primed, CacheWarmed, PowerSource, ...). encoding/json's Marshal output for
// a fixed struct type is deterministic (fields in declaration order, map
// keys sorted), so this round-trips between Seal and Verify. Seal and Verify
// MUST both call this helper - two divergent marshalling paths would
// silently break verification.
func manifestHash(m Manifest) (string, error) {
	m.BundleHash = ""
	b, err := json.Marshal(m)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), nil
}

// hashDir hashes every regular file except the manifest itself.
func hashDir(dir string) (map[string]string, error) {
	out := map[string]string{}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if e.IsDir() || e.Name() == manifestName || e.Name() == sealFileName {
			continue
		}
		f, err := os.Open(filepath.Join(dir, e.Name()))
		if err != nil {
			return nil, err
		}
		h := sha256.New()
		if _, err := io.Copy(h, f); err != nil {
			f.Close()
			return nil, err
		}
		f.Close()
		out[e.Name()] = hex.EncodeToString(h.Sum(nil))
	}
	return out, nil
}
