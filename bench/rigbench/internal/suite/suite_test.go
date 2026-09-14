package suite

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const demoSuite = `
id: demo
version: 1
passes: 3
titles:
  - id: alien-isolation
    label: "Alien: Isolation"
    tier: A
    presets:
      couch-4k:   { resolution: "3840x2160" }
      couch-1080: { resolution: "1920x1080" }
  - id: cyberpunk2077
    tier: A
    presets:
      couch-1440: { resolution: "2560x1440" }
    variants:
      rt-off: { preset: high }
      rt-low: { preset: raytracing-low, resolution: "1920x1080" }
  - id: elden-ring
    tier: C
    compat_only: true
    passes: 1
`

func writeSuite(t *testing.T, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "demo.yaml")
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestLoadAndExpandCellsDeterministically(t *testing.T) {
	s, err := Load(writeSuite(t, demoSuite))
	if err != nil {
		t.Fatal(err)
	}
	cells := s.Cells()
	got := make([]string, 0, len(cells))
	for _, c := range cells {
		got = append(got, c.Key())
	}
	want := []string{
		"alien-isolation/couch-1080/default", "alien-isolation/couch-4k/default",
		"cyberpunk2077/couch-1440/rt-low", "cyberpunk2077/couch-1440/rt-off",
		"elden-ring/default/default",
	}
	if strings.Join(got, " ") != strings.Join(want, " ") {
		t.Fatalf("cells = %v\nwant    %v", got, want)
	}
	// variant wins on a key clash
	rtLow := cells[2]
	if rtLow.Settings["resolution"] != "1920x1080" || rtLow.Settings["preset"] != "raytracing-low" {
		t.Fatalf("merged settings = %v", rtLow.Settings)
	}
	if rtLow.SettingsFlag() != "preset=raytracing-low,resolution=1920x1080" {
		t.Fatalf("SettingsFlag = %q", rtLow.SettingsFlag())
	}
	if cells[0].Passes != 3 || cells[4].Passes != 1 {
		t.Fatalf("passes: %d %d", cells[0].Passes, cells[4].Passes)
	}
	if !cells[4].Title.CompatOnly {
		t.Fatal("elden-ring should be compat_only")
	}
}

func TestLoadRejectsBadSuites(t *testing.T) {
	bad := map[string]string{
		"no id":         "version: 1\npasses: 3\ntitles: [{id: a}]\n",
		"zero passes":   "id: x\nversion: 1\npasses: 0\ntitles: [{id: a}]\n",
		"no titles":     "id: x\nversion: 1\npasses: 1\n",
		"dup title":     "id: x\nversion: 1\npasses: 1\ntitles: [{id: a}, {id: a}]\n",
		"bad tier":      "id: x\nversion: 1\npasses: 1\ntitles: [{id: a, tier: S}]\n",
		"unsafe preset": "id: x\nversion: 1\npasses: 1\ntitles: [{id: a, presets: {\"a b\": {}}}]\n",
	}
	for name, body := range bad {
		if _, err := Load(writeSuite(t, body)); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
}

func TestRunSetManifestRoundTrip(t *testing.T) {
	s, _ := Load(writeSuite(t, demoSuite))
	started := time.Date(2026, 9, 5, 19, 4, 11, 0, time.UTC)
	amb := 22.0
	rs := NewRunSet(s, "dd2893b5b4d4b3b8", "b4b7fd2c7514086d", started, &amb)
	if rs.RunSetID != "demo-v1-20260905T190411Z" {
		t.Fatalf("runset id = %s", rs.RunSetID)
	}
	if len(rs.Cells) != 5 || rs.Cells[0].Status != "pending" || rs.Cells[0].PassesExpected != 3 {
		t.Fatalf("cells = %+v", rs.Cells)
	}
	cell := rs.Cell(s.Cells()[1])
	cell.Status = "ok"
	cell.PassesOK = 3
	cell.RunIDs = []string{"a", "b", "c"}
	root := t.TempDir()
	p, err := rs.Write(root)
	if err != nil {
		t.Fatal(err)
	}
	if p != filepath.Join(root, "2026-09-05", "dd2893b5b4d4b3b8", "demo-v1-20260905T190411Z.runset.json") {
		t.Fatalf("path = %s", p)
	}
	back, err := ReadRunSet(p)
	if err != nil {
		t.Fatal(err)
	}
	if back.Cells[1].Status != "ok" || len(back.Cells[1].RunIDs) != 3 || back.Environment.AmbientC == nil {
		t.Fatalf("round trip lost data: %+v", back.Cells[1])
	}
	if back.FinishedAt != nil {
		t.Fatal("finished_at must be null until Finish")
	}
}

func TestClassifyFailure(t *testing.T) {
	cases := map[string]string{
		"":                            ReasonUnknown,
		"run terminated by interrupt": ReasonTerminated,
		"gamerun: alien requires a desktop session, but this is":                      ReasonSessionMismatch,
		"rung 0 pass 1 launch: exit status 1":                                         ReasonLaunchFailed,
		"rung 0 pass 2 result: no benchmark result in x within 4m0s":                  ReasonNoResult,
		"pass 1: find MangoHud log: no MangoHud log at/after this run's launch in /x": ReasonNoResult,
		"rung 0 pass 1 import: refusing to import x: paired presents":                 ReasonImportRefused,
		"rung 1 settings: write failed":                                               ReasonSettingsFailed,
		"fixed_route x: cannot disable Steam Cloud (...)":                             ReasonSaveGuard,
		"route \"x\" (declared by y) not found in routes":                             ReasonNotRunnableHere,
		"something else entirely":                                                     ReasonUnknown,
	}
	for msg, want := range cases {
		if got := ClassifyFailure(msg); got != want {
			t.Errorf("ClassifyFailure(%q) = %s, want %s", msg, got, want)
		}
	}
}
