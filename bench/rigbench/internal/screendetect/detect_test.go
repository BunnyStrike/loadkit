package screendetect

import (
	"errors"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"testing"
)

// existingTestSignature returns a copy of the fixture Signature used by the
// pre-existing tests (testSig), for tests that need to mutate a field (e.g.
// Aspect) without affecting other tests.
func existingTestSignature(t *testing.T) Signature {
	t.Helper()
	return testSig()
}

// existingTestShotPath returns the shot path used alongside testSig() by the
// pre-existing tests: the reference image itself, matched against its own
// signature (identity case).
func existingTestShotPath(t *testing.T) string {
	t.Helper()
	return filepath.Join("testdata", "gr-clean.png")
}

// The reference is gr-clean itself (a real modal capture). Region is tight on
// the icon+title row of the opaque dialog banner (not the message text or the
// "A OK" button below it) so a bright background behind the modal (main menu)
// does not swamp the signature.
func testSig() Signature {
	return Signature{
		Name:      "controller_disconnected",
		Reference: filepath.Join("testdata", "gr-clean.png"),
		Region:    [4]float64{0.40, 0.30, 0.59, 0.34},
		Threshold: 0.05,
		Dismiss:   "btn:a",
	}
}

func TestMatchPresentAndAbsent(t *testing.T) {
	sig := testSig()
	cases := []struct {
		shot        string
		wantPresent bool
	}{
		{"gr-clean.png", true},      // identity: reference vs itself
		{"gr-retry.png", true},      // independent modal capture, same tab
		{"modal-on-menu.png", true}, // modal on a DIFFERENT background (main menu)
		{"graphics-tab.png", false}, // settings tab, NO modal
		{"cp-menu.png", false},      // clean main menu, NO modal (opening dismiss guard site)
	}
	for _, c := range cases {
		present, score, err := Match(filepath.Join("testdata", c.shot), sig)
		if err != nil {
			t.Fatalf("%s: Match error: %v", c.shot, err)
		}
		if present != c.wantPresent {
			t.Errorf("%s: present=%v (score %.4f), want %v", c.shot, present, score, c.wantPresent)
		}
	}
}

func TestMatchSeparationHasMargin(t *testing.T) {
	sig := testSig()
	_, clean, _ := Match(filepath.Join("testdata", "gr-retry.png"), sig)      // present
	_, absent, _ := Match(filepath.Join("testdata", "graphics-tab.png"), sig) // absent
	if !(clean < absent) {
		t.Fatalf("modal score %.4f should be below no-modal score %.4f", clean, absent)
	}
	if absent-clean < 0.10 {
		t.Errorf("separation too small: modal %.4f vs no-modal %.4f (want >= 0.10 apart)", clean, absent)
	}
}

// TestMatchCleanMenuIsAbsentWithMargin proves the FIRST
// dismiss:controller_disconnected guard (fired at the game's main menu, before
// any modal has appeared) will not false-fire on a clean menu. If cp-menu.png
// scored anywhere near "present", the guard would send a spurious btn:a and
// activate CONTINUE — corrupting navigation. Mirrors
// TestMatchSeparationHasMargin but anchors on the clean-menu fixture instead
// of the settings tab.
func TestMatchCleanMenuIsAbsentWithMargin(t *testing.T) {
	sig := testSig()
	_, modal, err := Match(filepath.Join("testdata", "gr-clean.png"), sig) // present
	if err != nil {
		t.Fatalf("gr-clean.png: Match error: %v", err)
	}
	_, menu, err := Match(filepath.Join("testdata", "cp-menu.png"), sig) // absent
	if err != nil {
		t.Fatalf("cp-menu.png: Match error: %v", err)
	}
	if !(menu > modal) {
		t.Fatalf("clean-menu score %.4f should be above modal score %.4f", menu, modal)
	}
	if menu-modal < 0.05 {
		t.Errorf("separation too small: clean menu %.4f vs modal %.4f (want >= 0.05 apart)", menu, modal)
	}
}

// The same detector identifies the REDlauncher screen so the runner can click
// Play only while the launcher is actually up. The signature keys on the
// "Cyberpunk 2077 / Ultimate Edition" title block, which is identical whether
// the Play button is focused (yellow) or not (white) and clearly unlike the
// game's own main menu.
func launcherSig() Signature {
	return Signature{
		Name:      "redlauncher",
		Reference: filepath.Join("testdata", "redlauncher-ref.png"),
		Region:    [4]float64{0.10, 0.14, 0.36, 0.24},
		Threshold: 0.10,
		Dismiss:   "btn:a",
	}
}

func TestMatchLauncherPresentAndAbsent(t *testing.T) {
	sig := launcherSig()
	cases := []struct {
		shot        string
		wantPresent bool
	}{
		{"redlauncher-focused.png", true},   // launcher, Play focused (yellow)
		{"redlauncher-unfocused.png", true}, // launcher, Play NOT focused (white)
		{"cp-menu.png", false},              // the game's own main menu
		{"graphics-tab.png", false},         // in-game settings
	}
	for _, c := range cases {
		present, score, err := Match(filepath.Join("testdata", c.shot), sig)
		if err != nil {
			t.Fatalf("%s: %v", c.shot, err)
		}
		if present != c.wantPresent {
			t.Errorf("%s: present=%v (score %.4f), want %v", c.shot, present, score, c.wantPresent)
		}
	}
}

func TestMatchFailsLoudOnUnreadable(t *testing.T) {
	sig := testSig()
	if _, _, err := Match(filepath.Join("testdata", "does-not-exist.png"), sig); err == nil {
		t.Error("Match() = nil error for a missing shot; a detector that cannot see must fail loud")
	}
	bad := sig
	bad.Reference = filepath.Join("testdata", "does-not-exist.png")
	if _, _, err := Match(filepath.Join("testdata", "gr-clean.png"), bad); err == nil {
		t.Error("Match() = nil error for a missing reference; must fail loud")
	}
	zero := sig
	zero.Region = [4]float64{0.5, 0.5, 0.5, 0.5} // zero area
	if _, _, err := Match(filepath.Join("testdata", "gr-clean.png"), zero); err == nil {
		t.Error("Match() = nil error for a zero-area region; must fail loud")
	}
	outOfRange := sig
	outOfRange.Region = [4]float64{0.5, 0.5, 1.4, 0.6} // x1 > 1
	if _, _, err := Match(filepath.Join("testdata", "gr-clean.png"), outOfRange); err == nil {
		t.Error("Match() = nil error for an out-of-range region; must fail loud")
	}
}

// makeTestImage writes a solid-color PNG of the given pixel size to a temp
// file and returns its path. The committed fixtures are all 960x540 (exactly
// 16:9), so a differently-shaped image is generated programmatically rather
// than committing a new binary fixture, to exercise aspect ratios the
// fixtures cannot represent.
func makeTestImage(t *testing.T, w, h int) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: 120, G: 120, B: 120, A: 255})
		}
	}
	path := filepath.Join(t.TempDir(), "generated.png")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		t.Fatal(err)
	}
	return path
}

// TestMatchAspectMismatchIsSentinelError proves the SHOT-aspect guard still
// fires ErrAspectMismatch when the reference itself agrees with the declared
// Aspect (so the reference is well-formed) but the live shot does not. The
// reference stays a real 16:9 fixture and only the shot is swapped for a
// generated 16:10 image, isolating this case from a malformed reference.
func TestMatchAspectMismatchIsSentinelError(t *testing.T) {
	sig := existingTestSignature(t)     // reference: real 960x540 (16:9) fixture
	sig.Aspect = "16:9"                 // agrees with the reference
	shot := makeTestImage(t, 1280, 800) // 16:10 - the shot cannot be judged
	_, _, err := Match(shot, sig)
	if !errors.Is(err, ErrAspectMismatch) {
		t.Fatalf("want ErrAspectMismatch, got %v", err)
	}
	if errors.Is(err, ErrMalformedSignature) {
		t.Fatalf("a shot-only mismatch must not also read as a malformed signature: %v", err)
	}
}

// TestMatchMalformedReferenceAspectIsDistinctError proves the REFERENCE guard
// added for the aspect finding: a signature whose own Reference disagrees with
// its declared Aspect is a malformed signature - distinguishable from
// ErrAspectMismatch - even when the live shot itself is a perfectly good 16:9
// capture. Before this guard, only the shot was checked, so a mistyped Aspect
// on the Reference would silently pass every correctly-shaped shot.
func TestMatchMalformedReferenceAspectIsDistinctError(t *testing.T) {
	sig := testSig()
	sig.Aspect = "16:9"
	sig.Reference = makeTestImage(t, 1280, 800)                        // 16:10 - disagrees with declared 16:9
	_, _, err := Match(filepath.Join("testdata", "gr-clean.png"), sig) // shot IS 16:9
	if !errors.Is(err, ErrMalformedSignature) {
		t.Fatalf("want ErrMalformedSignature, got %v", err)
	}
	if errors.Is(err, ErrAspectMismatch) {
		t.Fatalf("a malformed reference must not also read as ErrAspectMismatch: %v", err)
	}
}

// TestMatchAspectReferenceAndShotAgreePasses is the pass case: both the
// reference and the (different) live shot agree with the declared Aspect, so
// Match proceeds to the region comparison without error.
func TestMatchAspectReferenceAndShotAgreePasses(t *testing.T) {
	sig := testSig() // reference: gr-clean.png, 960x540 (16:9)
	sig.Aspect = "16:9"
	if _, _, err := Match(filepath.Join("testdata", "gr-retry.png"), sig); err != nil { // shot: also 960x540
		t.Fatalf("reference and shot both matching the declared aspect must not error: %v", err)
	}
}

func TestMatchEmptyAspectSkipsTheCheck(t *testing.T) {
	sig := existingTestSignature(t)
	sig.Aspect = "" // existing recipes have no aspect field
	if _, _, err := Match(existingTestShotPath(t), sig); err != nil {
		t.Fatalf("empty Aspect must not error: %v", err)
	}
}

func TestMatchMatchingAspectProceeds(t *testing.T) {
	sig := existingTestSignature(t)
	sig.Aspect = "16:9"
	if _, _, err := Match(existingTestShotPath(t), sig); err != nil {
		t.Fatalf("matching aspect must not error: %v", err)
	}
}

func TestParseAspect(t *testing.T) {
	cases := []struct {
		in   string
		want float64
		ok   bool
	}{
		{"16:9", 16.0 / 9.0, true},
		{"16:10", 1.6, true},
		{"4:3", 4.0 / 3.0, true},
		{"", 0, false},
		{"16", 0, false},
		{"16:0", 0, false},
		{"a:b", 0, false},
	}
	for _, c := range cases {
		got, err := parseAspect(c.in)
		if c.ok && (err != nil || math.Abs(got-c.want) > 1e-9) {
			t.Errorf("parseAspect(%q) = %v, %v; want %v", c.in, got, err, c.want)
		}
		if !c.ok && err == nil {
			t.Errorf("parseAspect(%q) should error", c.in)
		}
	}
}
