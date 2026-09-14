package settings

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// miniConfig is the real UserSettings.json shape (verified 2026-07-23): a
// top-level version + data[] of groups, each with options[] of {name,value}.
const miniConfig = `{
  "version": 140,
  "data": [
    { "group_name": "/graphics/raytracing", "options": [
      { "name": "RayTracing", "type": "bool", "value": true, "default_value": false }
    ]},
    { "group_name": "/graphics/presets", "options": [
      { "name": "FSR2_Sharpness", "type": "float", "value": 0.5, "default_value": 0.5 }
    ]}
  ]
}`

func TestWriteEditsNamedValues(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "UserSettings.json")
	os.WriteFile(p, []byte(miniConfig), 0o644)

	fieldMap := map[string]string{"ray_tracing": "RayTracing", "fsr_sharpness": "FSR2_Sharpness"}
	rung := Rung{"ray_tracing": false, "fsr_sharpness": 0.85}

	h, err := Write(p, fieldMap, rung)
	if err != nil {
		t.Fatal(err)
	}
	if len(h) != 64 {
		t.Fatalf("hash %q is not sha256 hex", h)
	}

	// Read back and assert the named values changed.
	var doc map[string]interface{}
	b, _ := os.ReadFile(p)
	json.Unmarshal(b, &doc)
	got := map[string]interface{}{}
	for _, g := range doc["data"].([]interface{}) {
		for _, o := range g.(map[string]interface{})["options"].([]interface{}) {
			om := o.(map[string]interface{})
			got[om["name"].(string)] = om["value"]
		}
	}
	if got["RayTracing"] != false {
		t.Errorf("RayTracing = %v, want false", got["RayTracing"])
	}
	if got["FSR2_Sharpness"] != 0.85 {
		t.Errorf("FSR2_Sharpness = %v, want 0.85", got["FSR2_Sharpness"])
	}
}

func TestWriteHashIsStableForSameContent(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "UserSettings.json")
	os.WriteFile(p, []byte(miniConfig), 0o644)
	fm := map[string]string{"fsr_sharpness": "FSR2_Sharpness"}
	h1, _ := Write(p, fm, Rung{"fsr_sharpness": 0.7})
	h2, _ := Write(p, fm, Rung{"fsr_sharpness": 0.7})
	if h1 != h2 {
		t.Fatalf("same write produced different hashes: %s vs %s", h1, h2)
	}
}

func TestWriteRejectsUnknownRungField(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "UserSettings.json")
	os.WriteFile(p, []byte(miniConfig), 0o644)
	// rung field not in the field map -> must fail loudly, not silently skip.
	_, err := Write(p, map[string]string{"ray_tracing": "RayTracing"}, Rung{"bogus": 1})
	if err == nil {
		t.Fatal("Write() = nil for an unmapped rung field; a silently dropped setting corrupts the record")
	}
}

func TestWriteFailsWhenSettingNameAbsent(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "UserSettings.json")
	os.WriteFile(p, []byte(miniConfig), 0o644)
	// mapped to a setting name the config does not contain -> fail loudly.
	fm := map[string]string{"x": "NoSuchSetting"}
	if _, err := Write(p, fm, Rung{"x": 1}); err == nil {
		t.Fatal("Write() = nil when the target setting is absent from the config")
	}
}
