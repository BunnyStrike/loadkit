package bundle

import (
	"encoding/json"
	"strings"
	"testing"
)

// TestAmbientCAbsentIsOmitted is the hash-safety guard for the one field
// this change adds to Manifest. Verify re-marshals a manifest read from disk
// and compares the hash, so a new field that marshals to anything at all for
// old bundles ("ambient_c":null, "ambient_c":0) would silently break every
// sealed bundle's verification. A nil pointer with omitempty marshals to
// nothing, which is the property pinned here.
func TestAmbientCAbsentIsOmitted(t *testing.T) {
	legacy := []byte(`{"run_id":"r","device_id":"d","platform_id":"p","workload":"w","pass":1,` +
		`"settings":{"a":"b"},"settings_hash":"","primed":true,"cache_warmed":true,` +
		`"shader_cache_state":"warmed","capture_tool":"mangohud","capture_tool_version":"",` +
		`"rigbench_version":"0.1.0","capture_source":"imported","power_source":"none",` +
		`"storage_source":"internal","steam_build_id":"","started_at":"2026-01-01T00:00:00Z",` +
		`"files":{},"bundle_hash":"abc"}`)
	var m Manifest
	if err := json.Unmarshal(legacy, &m); err != nil {
		t.Fatal(err)
	}
	if m.AmbientC != nil {
		t.Fatalf("AmbientC = %v on a manifest that never had one, want nil", *m.AmbientC)
	}
	out, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), "ambient_c") {
		t.Fatalf("a manifest without ambient_c must marshal without the key (hash safety); got %s", out)
	}
}

func TestAmbientCPresentIsSerialised(t *testing.T) {
	v := 22.5
	m := Manifest{RunID: "r", AmbientC: &v}
	out, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), `"ambient_c":22.5`) {
		t.Fatalf("want ambient_c 22.5 in %s", out)
	}
	var back Manifest
	if err := json.Unmarshal(out, &back); err != nil {
		t.Fatal(err)
	}
	if back.AmbientC == nil || *back.AmbientC != 22.5 {
		t.Fatalf("round trip lost ambient_c: %+v", back.AmbientC)
	}
}
