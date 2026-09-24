package settings

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteKeyValueEditsMappedKeysPreservingFormat(t *testing.T) {
	tmpl := filepath.Join("testdata", "ai-benchmark-template.txt")
	out := filepath.Join(t.TempDir(), "BENCHMARK.TXT")
	fieldMap := map[string]string{
		"resolution": "FullScreen Resolution 30bpp",
		"vsync":      "Vertical Sync",
	}
	rung := Rung{"resolution": "2560x1440", "vsync": "Off"}
	sum, err := WriteKeyValue(tmpl, out, fieldMap, rung)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(out)
	// CR line endings preserved (no LF introduced).
	if strings.Contains(string(raw), "\n") {
		t.Error("writer introduced LF; the game's template uses lone-CR endings")
	}
	lines := strings.Split(string(raw), "\r")
	find := func(prefix string) string {
		for _, l := range lines {
			if strings.HasPrefix(l, prefix) {
				return l
			}
		}
		return ""
	}
	if got := find("FullScreen Resolution 30bpp="); got != "FullScreen Resolution 30bpp=2560x1440" {
		t.Errorf("resolution not set: %q", got)
	}
	if got := find("Vertical Sync="); got != "Vertical Sync=Off" {
		t.Errorf("vsync not set: %q", got)
	}
	// A section header and an unmapped line survive untouched.
	if find("Graphics") != "Graphics" || find("AntiAliasing=") != "AntiAliasing=SMAA T1x" {
		t.Error("unmapped lines/headers were altered")
	}
	// Returned hash is the sha256 of the written bytes.
	want := sha256.Sum256(raw)
	if sum != hex.EncodeToString(want[:]) {
		t.Errorf("hash %s != sha256 of written bytes", sum)
	}
}

func TestWriteKeyValueFailsLoud(t *testing.T) {
	tmpl := filepath.Join("testdata", "ai-benchmark-template.txt")
	out := filepath.Join(t.TempDir(), "b.txt")
	// unmapped rung field
	if _, err := WriteKeyValue(tmpl, out, map[string]string{}, Rung{"resolution": "x"}); err == nil {
		t.Error("no error for a rung field with no mapping")
	}
	// mapped key absent from the template
	fm := map[string]string{"bogus": "No Such Key"}
	if _, err := WriteKeyValue(tmpl, out, fm, Rung{"bogus": "1"}); err == nil {
		t.Error("no error for a mapped key absent from the template")
	}
}

func TestWriteKeyValueWithAppliesExtraKeys(t *testing.T) {
	dir := t.TempDir()
	tmpl := filepath.Join(dir, "T.TXT")
	trig := filepath.Join(dir, "B.TXT")
	if err := os.WriteFile(tmpl, []byte("Graphics\rFullScreen Resolution 30bpp=1920x1080\rVertical Sync=On\rParticles=Ultra"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := WriteKeyValueWith(tmpl, trig, map[string]string{"resolution": "FullScreen Resolution 30bpp"},
		Rung{"resolution": "3440x1440"}, map[string]string{"Vertical Sync": "Off"}); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(trig)
	want := "Graphics\rFullScreen Resolution 30bpp=3440x1440\rVertical Sync=Off\rParticles=Ultra"
	if string(got) != want {
		t.Fatalf("got %q", got)
	}
}

func TestWriteKeyValueWithRefusesAnExtraKeyTheTemplateLacks(t *testing.T) {
	dir := t.TempDir()
	tmpl := filepath.Join(dir, "T.TXT")
	if err := os.WriteFile(tmpl, []byte("A=1"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := WriteKeyValueWith(tmpl, filepath.Join(dir, "B.TXT"), nil, Rung{}, map[string]string{"Vertical Sync": "Off"}); err == nil {
		t.Fatal("wanted an error for a key the template does not have")
	}
}
