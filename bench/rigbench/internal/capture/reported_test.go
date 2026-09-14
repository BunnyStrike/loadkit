package capture

import (
	"os"
	"testing"
)

// The exact shape Alien: Isolation appends to its benchmark CSV - one long
// concatenated line, values running straight into the next key.
const alienSettingsLine = "Engine Settings,,,,\n" +
	"GraphicsStereo Mode=OffDepth of Field=OnLevel of Detail=UltraTexture Filtering=Anisotropic 16x" +
	"Full Screen=FullScreenDeep Colour (30bpp)=OnFullScreen Resolution 30bpp=2560x1440" +
	"FullScreen Resolution 24bpp=2560x1440Windowed Resolution=1920x1200Vertical Sync=OnParticles=Ultra\n"

func TestReportedResolutionReadsAliensOwnReadback(t *testing.T) {
	got, ok := ReportedResolution("alien-isolation", []byte(alienSettingsLine))
	if !ok || got != "2560x1440" {
		t.Errorf("ReportedResolution = (%q, %v), want (\"2560x1440\", true)", got, ok)
	}
}

// The real 2026-08-03 failure: asked for 1440p, the display had no such mode, the
// game fell back and said so in its own file. This is the case the guard exists for.
func TestReportedResolutionCatchesTheSilent4KFallback(t *testing.T) {
	raw := []byte("FullScreen Resolution 30bpp=3840x2160FullScreen Resolution 24bpp=3840x2160")
	got, ok := ReportedResolution("alien-isolation", raw)
	if !ok || got != "3840x2160" {
		t.Fatalf("ReportedResolution = (%q, %v), want (\"3840x2160\", true)", got, ok)
	}
	if SameResolution("2560x1440", got) {
		t.Error("SameResolution said a 1440p request matched a 3840x2160 readback - that is the bug")
	}
}

// Silence must never read as agreement.
func TestReportedResolutionUnknownFormatsReportNothing(t *testing.T) {
	for _, f := range []string{"mangohud", "sottr", "cyberpunk", "metro-exodus", ""} {
		if got, ok := ReportedResolution(f, []byte(alienSettingsLine)); ok {
			t.Errorf("format %q returned (%q, true); a format that does not self-report must return false", f, got)
		}
	}
}

func TestReportedResolutionMissingReadbackIsNotAMatch(t *testing.T) {
	if _, ok := ReportedResolution("alien-isolation", []byte("frame,fps,time\n0,60,0\n")); ok {
		t.Error("a result file with no settings readback must return ok=false")
	}
}

func TestSameResolutionMatchesTierAndRaw(t *testing.T) {
	cases := []struct {
		req, rep string
		want     bool
	}{
		{"2560x1440", "2560x1440", true},
		{"1440p", "2560x1440", true},     // rung written as a tier
		{"3440x1440", "2560x1440", true}, // ultrawide collapses by height, as couchrig tiers do
		{"1080p", "1920x1080", true},
		{"4k", "3840x2160", true},
		{"2560x1440", "3840x2160", false}, // the real fallback
		{"1080p", "2560x1440", false},
	}
	for _, c := range cases {
		if got := SameResolution(c.req, c.rep); got != c.want {
			t.Errorf("SameResolution(%q, %q) = %v, want %v", c.req, c.rep, got, c.want)
		}
	}
}

// If we cannot parse either side we have verified nothing, and "unverified" must
// not be reported as "matches".
func TestSameResolutionRefusesWhatItCannotParse(t *testing.T) {
	// "720p" is deliberately in here: couchrig has no 720p tier, so resTier cannot
	// place it and the pair must NOT be reported as verified.
	for _, c := range [][2]string{{"", "2560x1440"}, {"2560x1440", ""}, {"garbage", "2560x1440"}, {"2560x1440", "garbage"}, {"720p", "1280x720"}} {
		if SameResolution(c[0], c[1]) {
			t.Errorf("SameResolution(%q, %q) = true, want false - unparseable is not a match", c[0], c[1])
		}
	}
}

// Guards against the fixture drifting from the real file this was built from.
func TestRealAlienFixtureStillCarriesAReadback(t *testing.T) {
	raw, err := os.ReadFile("testdata/alien-isolation/benchmark.csv")
	if err != nil {
		t.Skip("no committed alien fixture; skipping")
	}
	if _, ok := ReportedResolution("alien-isolation", raw); !ok {
		t.Error("the committed alien fixture no longer carries a resolution readback - the guard would silently stop guarding")
	}
}
