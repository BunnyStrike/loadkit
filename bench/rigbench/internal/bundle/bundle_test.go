package bundle

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSealProducesStableHash(t *testing.T) {
	h1 := sealFixture(t)
	h2 := sealFixture(t)
	if h1 != h2 {
		t.Fatalf("identical content produced different hashes: %s vs %s", h1, h2)
	}
	if len(h1) != 64 {
		t.Fatalf("hash %q is not a sha256 hex digest", h1)
	}
}

func TestVerifyDetectsTampering(t *testing.T) {
	dir := t.TempDir()
	w, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Add("frames.csv", strings.NewReader("a,b\n1,2\n")); err != nil {
		t.Fatal(err)
	}
	w.SetManifest(Manifest{RunID: "r1", Workload: "test"})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}
	if err := Verify(dir); err != nil {
		t.Fatalf("Verify on an untouched bundle: %v", err)
	}

	if err := os.WriteFile(filepath.Join(dir, "frames.csv"), []byte("a,b\n9,9\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Verify(dir); err == nil {
		t.Fatal("Verify() = nil after tampering, want an error - an unverifiable bundle must never pass")
	}
}

func TestOpenReadsManifest(t *testing.T) {
	dir := t.TempDir()
	w, _ := New(dir)
	_ = w.Add("frames.csv", strings.NewReader("x\n"))
	w.SetManifest(Manifest{RunID: "abc", Workload: "blender"})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}
	m, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if m.RunID != "abc" || m.Workload != "blender" {
		t.Fatalf("Open() = %+v, want RunID=abc Workload=blender", m)
	}
	if m.BundleHash == "" {
		t.Error("BundleHash empty after Seal")
	}
	if m.RigbenchVersion == "" {
		t.Error("RigbenchVersion empty - a metric must trace to the binary that made it")
	}
}

// TestVerifyDetectsManifestFieldTampering is the regression test for the
// Critical finding: BundleHash must cover the manifest's own semantic
// fields, not just the raw capture files. Before the fix, editing Primed or
// Settings after sealing left Verify happily reporting the bundle intact.
func TestVerifyDetectsManifestFieldTampering(t *testing.T) {
	t.Run("flip Primed", func(t *testing.T) {
		dir := t.TempDir()
		w, err := New(dir)
		if err != nil {
			t.Fatal(err)
		}
		if err := w.Add("frames.csv", strings.NewReader("a,b\n1,2\n")); err != nil {
			t.Fatal(err)
		}
		w.SetManifest(Manifest{RunID: "r1", Workload: "test", Primed: true, CacheWarmed: true})
		if _, err := w.Seal(); err != nil {
			t.Fatal(err)
		}
		if err := Verify(dir); err != nil {
			t.Fatalf("Verify on an untouched bundle: %v", err)
		}

		m, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		m.Primed = false
		rewriteManifest(t, dir, m)

		if err := Verify(dir); err == nil {
			t.Fatal("Verify() = nil after flipping Primed, want an error - a validity gate must be covered by the bundle hash")
		}
	})

	t.Run("change Settings value", func(t *testing.T) {
		dir := t.TempDir()
		w, err := New(dir)
		if err != nil {
			t.Fatal(err)
		}
		if err := w.Add("frames.csv", strings.NewReader("a,b\n1,2\n")); err != nil {
			t.Fatal(err)
		}
		w.SetManifest(Manifest{RunID: "r1", Workload: "test", Settings: map[string]string{"resolution": "1440p", "preset": "high"}})
		if _, err := w.Seal(); err != nil {
			t.Fatal(err)
		}
		if err := Verify(dir); err != nil {
			t.Fatalf("Verify on an untouched bundle: %v", err)
		}

		m, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		m.Settings["resolution"] = "1080p"
		rewriteManifest(t, dir, m)

		if err := Verify(dir); err == nil {
			t.Fatal("Verify() = nil after editing Settings, want an error - \"ran at 1440p high\" must be a fact, not an editable claim")
		}
	})
}

// TestVerifyDetectsFileAddition proves an extra file dropped into a sealed
// bundle after the fact fails verification.
func TestVerifyDetectsFileAddition(t *testing.T) {
	dir := t.TempDir()
	w, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Add("frames.csv", strings.NewReader("a,b\n1,2\n")); err != nil {
		t.Fatal(err)
	}
	w.SetManifest(Manifest{RunID: "r1", Workload: "test"})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}
	if err := Verify(dir); err != nil {
		t.Fatalf("Verify on an untouched bundle: %v", err)
	}

	if err := os.WriteFile(filepath.Join(dir, "extra.csv"), []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Verify(dir); err == nil {
		t.Fatal("Verify() = nil after adding a file, want an error")
	}
}

// TestVerifyDetectsFileDeletion proves removing a captured file from a
// sealed bundle fails verification.
func TestVerifyDetectsFileDeletion(t *testing.T) {
	dir := t.TempDir()
	w, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Add("frames.csv", strings.NewReader("a,b\n1,2\n")); err != nil {
		t.Fatal(err)
	}
	if err := w.Add("sensors.csv", strings.NewReader("t,w\n0,50\n")); err != nil {
		t.Fatal(err)
	}
	w.SetManifest(Manifest{RunID: "r1", Workload: "test"})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}
	if err := Verify(dir); err != nil {
		t.Fatalf("Verify on an untouched bundle: %v", err)
	}

	if err := os.Remove(filepath.Join(dir, "sensors.csv")); err != nil {
		t.Fatal(err)
	}
	if err := Verify(dir); err == nil {
		t.Fatal("Verify() = nil after deleting a file, want an error")
	}
}

// TestVerifyDetectsFileRename proves renaming a captured file (same total
// bytes, same file count) fails verification.
func TestVerifyDetectsFileRename(t *testing.T) {
	dir := t.TempDir()
	w, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Add("frames.csv", strings.NewReader("a,b\n1,2\n")); err != nil {
		t.Fatal(err)
	}
	w.SetManifest(Manifest{RunID: "r1", Workload: "test"})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}
	if err := Verify(dir); err != nil {
		t.Fatalf("Verify on an untouched bundle: %v", err)
	}

	if err := os.Rename(filepath.Join(dir, "frames.csv"), filepath.Join(dir, "renamed.csv")); err != nil {
		t.Fatal(err)
	}
	if err := Verify(dir); err == nil {
		t.Fatal("Verify() = nil after renaming a file, want an error")
	}
}

// TestAddRejectsUnsafeNames guards against filenames that could corrupt
// bundle integrity: a name containing '/', '\', ':', or a newline must be
// rejected outright rather than silently corrupting the hash verification.
func TestAddRejectsUnsafeNames(t *testing.T) {
	dir := t.TempDir()
	w, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	cases := []string{"nested/name.csv", `nested\name.csv`, "name:with:colons.csv", "name\nwith\nnewline.csv"}
	for _, name := range cases {
		if err := w.Add(name, strings.NewReader("x")); err == nil {
			t.Errorf("Add(%q) = nil, want an error for an unsafe file name", name)
		}
	}
}

// rewriteManifest writes m back to dir's manifest.json, simulating a
// post-seal edit of the manifest by hand (bypassing Seal entirely).
func rewriteManifest(t *testing.T, dir string, m Manifest) {
	t.Helper()
	b, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), b, 0o644); err != nil {
		t.Fatal(err)
	}
}

func sealFixture(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	w, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Add("frames.csv", strings.NewReader("a,b\n1,2\n")); err != nil {
		t.Fatal(err)
	}
	if err := w.Add("sensors.csv", strings.NewReader("t,w\n0,50\n")); err != nil {
		t.Fatal(err)
	}
	w.SetManifest(Manifest{RunID: "fixed", Workload: "test"})
	h, err := w.Seal()
	if err != nil {
		t.Fatal(err)
	}
	return h
}
