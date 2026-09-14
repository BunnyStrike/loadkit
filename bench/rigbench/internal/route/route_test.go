package route

import (
	"os"
	"path/filepath"
	"testing"

	"gopkg.in/yaml.v3"
)

func TestLoadReadsSteps(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "r.route.yaml")
	os.WriteFile(p, []byte("name: demo\nsteps:\n  - btn:ddown\n  - wait:400\n  - btn:a\n"), 0o644)

	r, err := Load(p)
	if err != nil {
		t.Fatal(err)
	}
	if r.Name != "demo" {
		t.Errorf("Name = %q", r.Name)
	}
	if len(r.Steps) != 3 || r.Steps[0].Token != "btn:ddown" || r.Steps[2].Token != "btn:a" {
		t.Errorf("Steps = %v", r.Steps)
	}
}

func TestLoadRejectsEmptyRoute(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "e.route.yaml")
	os.WriteFile(p, []byte("name: empty\nsteps: []\n"), 0o644)
	if _, err := Load(p); err == nil {
		t.Fatal("Load() = nil for a route with no steps; it can never do anything")
	}
}

func TestShippedRoutesAreValid(t *testing.T) {
	rs, err := LoadDir("../../routes")
	if err != nil {
		t.Fatalf("shipped routes do not load: %v", err)
	}
	if _, ok := rs["cyberpunk-benchmark"]; !ok {
		t.Fatalf("cyberpunk-benchmark route missing; got %v", keys(rs))
	}
}

func keys(m map[string]Route) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func TestIsDismiss(t *testing.T) {
	if name, ok := IsDismiss("dismiss:controller_disconnected"); !ok || name != "controller_disconnected" {
		t.Errorf("IsDismiss(dismiss:controller_disconnected) = (%q,%v)", name, ok)
	}
	for _, step := range []string{"btn:a", "wait:400", "btn:x", "dismiss:", "dismissx"} {
		if _, ok := IsDismiss(step); ok {
			t.Errorf("IsDismiss(%q) = ok; want not a dismiss step", step)
		}
	}
}

func TestIsCapture(t *testing.T) {
	cases := []struct {
		step    string
		want    Capture
		wantOK  bool
		wantErr bool
	}{
		{"capture:60", Capture{Seconds: 60}, true, false},
		{"capture:orbit:90", Capture{Seconds: 90, Orbit: true}, true, false},
		{"btn:a", Capture{}, false, false}, // not a capture step
		{"wait:400", Capture{}, false, false},
		{"capture:foo", Capture{}, true, true}, // malformed -> loud error, not silently skipped
		{"capture:0", Capture{}, true, true},   // non-positive
		{"capture:-5", Capture{}, true, true},
	}
	for _, c := range cases {
		got, ok, err := IsCapture(c.step)
		if ok != c.wantOK || (err != nil) != c.wantErr || (err == nil && got != c.want) {
			t.Errorf("IsCapture(%q) = (%+v, %v, err=%v), want (%+v, %v, err?=%v)", c.step, got, ok, err, c.want, c.wantOK, c.wantErr)
		}
	}
}

func TestSingleCapture(t *testing.T) {
	// exactly one
	c, idx, err := SingleCapture([]Step{{Token: "btn:a"}, {Token: "wait:500"}, {Token: "capture:60"}, {Token: "btn:b"}})
	if err != nil || idx != 2 || c.Seconds != 60 {
		t.Errorf("one capture: got (%+v, %d, %v), want ({60 false}, 2, nil)", c, idx, err)
	}
	// none -> error (nothing measured)
	if _, _, err := SingleCapture([]Step{{Token: "btn:a"}, {Token: "wait:100"}}); err == nil {
		t.Error("no capture step must error (nothing would be measured)")
	}
	// two -> error (ambiguous)
	if _, _, err := SingleCapture([]Step{{Token: "capture:60"}, {Token: "wait:100"}, {Token: "capture:orbit:30"}}); err == nil {
		t.Error("two capture steps must error (ambiguous window)")
	}
	// malformed capture propagates the loud error
	if _, _, err := SingleCapture([]Step{{Token: "capture:xyz"}}); err == nil {
		t.Error("malformed capture must propagate an error, not be skipped")
	}
}

func TestStepUnmarshalScalar(t *testing.T) {
	var r Route
	y := "name: t\nsteps:\n  - btn:a\n  - wait:400\n"
	if err := yaml.Unmarshal([]byte(y), &r); err != nil {
		t.Fatal(err)
	}
	if len(r.Steps) != 2 {
		t.Fatalf("want 2 steps, got %d", len(r.Steps))
	}
	if r.Steps[0].Token != "btn:a" || r.Steps[0].Retries != 0 || r.Steps[0].OnFail != nil {
		t.Errorf("scalar step should carry only a token: %+v", r.Steps[0])
	}
}

func TestStepUnmarshalMapping(t *testing.T) {
	var r Route
	y := "name: t\nsteps:\n  - expect: graphics_tab\n    on_fail: [btn:rb, wait:500]\n    retries: 3\n"
	if err := yaml.Unmarshal([]byte(y), &r); err != nil {
		t.Fatal(err)
	}
	s := r.Steps[0]
	if s.Token != "expect:graphics_tab" {
		t.Errorf("token = %q, want expect:graphics_tab", s.Token)
	}
	if s.Retries != 3 {
		t.Errorf("retries = %d, want 3", s.Retries)
	}
	if len(s.OnFail) != 2 || s.OnFail[0] != "btn:rb" || s.OnFail[1] != "wait:500" {
		t.Errorf("on_fail = %v", s.OnFail)
	}
}

func TestStepUnmarshalMappingWithoutExpectIsError(t *testing.T) {
	var r Route
	y := "name: t\nsteps:\n  - on_fail: [btn:rb]\n    retries: 2\n"
	if err := yaml.Unmarshal([]byte(y), &r); err == nil {
		t.Fatal("a mapping step without expect: must error, not silently do nothing")
	}
}

func TestStepUnmarshalNegativeRetriesIsError(t *testing.T) {
	var r Route
	y := "name: t\nsteps:\n  - expect: x\n    retries: -1\n"
	if err := yaml.Unmarshal([]byte(y), &r); err == nil {
		t.Fatal("negative retries must error")
	}
}

func TestIsExpect(t *testing.T) {
	if s, ok := IsExpect("expect:graphics_tab"); !ok || s != "graphics_tab" {
		t.Errorf("IsExpect = %q, %v", s, ok)
	}
	if _, ok := IsExpect("expect:"); ok {
		t.Error("bare expect: is not a valid checkpoint")
	}
	if _, ok := IsExpect("btn:a"); ok {
		t.Error("btn:a is not an expect step")
	}
}
