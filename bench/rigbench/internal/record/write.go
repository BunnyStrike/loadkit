package record

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/capture"
	"github.com/bunnystrike/rigbench/internal/schema"
)

// Path is where a record lives under root: <root>/<YYYY-MM-DD>/<device_id>/<run_id>.json,
// the date being captured_at in UTC. An unparseable captured_at falls into an
// "undated" folder rather than being invented.
func Path(root string, r Record) string {
	return filepath.Join(Dir(root, r), r.RunID+".json")
}

// Dir is the record's date/device folder.
func Dir(root string, r Record) string {
	day := "undated"
	if t, err := time.Parse(time.RFC3339, r.CapturedAt); err == nil {
		day = t.UTC().Format("2006-01-02")
	}
	return filepath.Join(root, day, r.Device.ID)
}

// Marshal renders a record as indented JSON with a trailing newline. Maps
// marshal with sorted keys and struct fields in declaration order, so the
// output is stable for diffing.
func Marshal(r Record) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetIndent("", "  ")
	enc.SetEscapeHTML(false)
	if err := enc.Encode(r); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// Write validates and writes the record (temp + rename), returning its path.
func Write(root string, r Record) (string, error) {
	b, err := Marshal(r)
	if err != nil {
		return "", fmt.Errorf("record %s: marshal: %w", r.RunID, err)
	}
	if err := schema.ValidateRecord(b); err != nil {
		return "", fmt.Errorf("record %s does not satisfy record.schema.json: %w", r.RunID, err)
	}
	path := Path(root, r)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".record-*")
	if err != nil {
		return "", err
	}
	name := tmp.Name()
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(name)
		return "", err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return "", err
	}
	if err := os.Rename(name, path); err != nil {
		os.Remove(name)
		return "", err
	}
	return path, nil
}

// Read loads a record from disk.
func Read(path string) (Record, error) {
	var r Record
	b, err := os.ReadFile(path)
	if err != nil {
		return r, err
	}
	if err := json.Unmarshal(b, &r); err != nil {
		return r, fmt.Errorf("record %s: %w", path, err)
	}
	return r, nil
}

// BundleFacts is what FromBundleDir reads off a sealed bundle for Build.
type BundleFacts struct {
	Manifest    bundle.Manifest
	MetricsJSON []byte
	Trace       *capture.Trace // parsed frames.csv when the capture tool was MangoHud
}

// FromBundleDir verifies a sealed bundle and reads what a record needs from
// it. A bundle that fails verification is refused: a record must never cite
// a hash the files no longer match.
func FromBundleDir(dir string) (BundleFacts, error) {
	var f BundleFacts
	if err := bundle.Verify(dir); err != nil {
		return f, err
	}
	m, err := bundle.Open(dir)
	if err != nil {
		return f, err
	}
	f.Manifest = m
	if b, err := os.ReadFile(filepath.Join(dir, "metrics.json")); err == nil {
		f.MetricsJSON = bytes.TrimSpace(b)
	}
	if m.CaptureTool == "mangohud" {
		if raw, err := os.ReadFile(filepath.Join(dir, "frames.csv")); err == nil {
			if tr, err := capture.NewMangoHud().Parse(bytes.NewReader(raw)); err == nil && len(tr.Extra) > 0 {
				f.Trace = &tr
			}
		}
	}
	return f, nil
}
