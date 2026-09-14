package gamerun

import (
	"errors"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"github.com/bunnystrike/rigbench/internal/route"
	"github.com/bunnystrike/rigbench/internal/screendetect"
)

// fakeDriver returns a configurable Capture() path and records every Send. If
// a sent token is a key in flipToOnSend, capturePath flips to the mapped
// value afterward — simulating a recovery input changing what is on screen,
// so expect:'s recovery loop can be driven deterministically from fixtures.
type fakeDriver struct {
	capturePath  string
	sent         []string
	flipToOnSend map[string]string
}

func (f *fakeDriver) Send(step string) error {
	f.sent = append(f.sent, step)
	if p, ok := f.flipToOnSend[step]; ok {
		f.capturePath = p
	}
	return nil
}
func (f *fakeDriver) Shoot(string) error       { return nil }
func (f *fakeDriver) Capture() (string, error) { return f.capturePath, nil }

// testSig returns the checkpoint signature shared by the expect:/dismiss:
// tests below, reusing screendetect's committed Task-1 fixture values (see
// screendetect/detect_test.go's testSig()) rather than inventing new ones.
func testSig(t *testing.T) screendetect.Signature {
	t.Helper()
	return screendetect.Signature{
		Name:      "cp",
		Reference: filepath.Join("..", "screendetect", "testdata", "gr-clean.png"),
		Region:    [4]float64{0.40, 0.30, 0.59, 0.34},
		Threshold: 0.05,
	}
}

// positiveFixture is an independent modal capture (same tab as the
// reference) that DOES match testSig.
func positiveFixture(t *testing.T) string {
	t.Helper()
	return filepath.Join("..", "screendetect", "testdata", "gr-retry.png")
}

// negativeFixture is a no-modal background that does NOT match testSig.
func negativeFixture(t *testing.T) string {
	t.Helper()
	return filepath.Join("..", "screendetect", "testdata", "graphics-tab.png")
}

// mismatchedAspectFixture writes a solid-color PNG shaped differently from the
// committed 960x540 (16:9) fixtures and returns its path. Used to test the
// SHOT half of screendetect's aspect guard (ErrAspectMismatch) in isolation
// from the reference half (ErrMalformedSignature): the reference stays a real
// 16:9 fixture and only the captured shot disagrees with the declared aspect.
func mismatchedAspectFixture(t *testing.T) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 1280, 800)) // 16:10
	for y := 0; y < 800; y++ {
		for x := 0; x < 1280; x++ {
			img.Set(x, y, color.RGBA{R: 90, G: 90, B: 90, A: 255})
		}
	}
	path := filepath.Join(t.TempDir(), "mismatched.png")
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

// contentBoxUndetectableFixture writes a PNG with a black band on ONE side
// only — never a real scaling-chain letterbox/pillarbox, which is always
// centered — so screendetect.detectContentBox's symmetry check rejects it
// with ErrContentBoxUndetectable regardless of Aspect. Used to test dismiss:'s
// skip policy for a signature that cannot be judged for this reason, distinct
// from the aspect-mismatch fixtures above.
func contentBoxUndetectableFixture(t *testing.T) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 960, 540))
	for y := 0; y < 540; y++ {
		for x := 0; x < 960; x++ {
			c := color.RGBA{R: 90, G: 90, B: 90, A: 255}
			if x < 300 { // one-sided black band, left only
				c = color.RGBA{A: 255}
			}
			img.Set(x, y, c)
		}
	}
	path := filepath.Join(t.TempDir(), "onesided.png")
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

func TestExpectPassesWhenSignatureMatches(t *testing.T) {
	d := &fakeDriver{capturePath: positiveFixture(t)} // shot that DOES match sig "cp"
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "expect:cp"}}}
	err := RunRoute(d, r, RunOptions{Checkpoints: map[string]screendetect.Signature{"cp": testSig(t)}})
	if err != nil {
		t.Fatalf("want pass, got %v", err)
	}
}

func TestExpectFailsRouteWhenSignatureAbsent(t *testing.T) {
	d := &fakeDriver{capturePath: negativeFixture(t)} // shot that does NOT match
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "expect:cp"}}}
	err := RunRoute(d, r, RunOptions{Checkpoints: map[string]screendetect.Signature{"cp": testSig(t)}})
	if err == nil {
		t.Fatal("an absent checkpoint must FAIL the route, not continue")
	}
}

// The whole point of the feature.
func TestExpectHardErrorsWithNoScreenshotBackend(t *testing.T) {
	d := &fakeDriver{capturePath: ""} // no screenshot backend
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "expect:cp"}}}
	err := RunRoute(d, r, RunOptions{Checkpoints: map[string]screendetect.Signature{"cp": testSig(t)}})
	if err == nil {
		t.Fatal("expect: must NOT degrade to a skip when it cannot see")
	}
}

// expect: must hard-fail on a genuine SHOT aspect mismatch — one of the four
// degrade-paths the whole branch exists to close. Mirrors
// TestDismissSkipsOnAspectMismatch's fixture setup: a well-formed signature
// (reference aspect agrees with declared Aspect) paired with a shot of a
// different aspect, so the failure genuinely comes from the shot rather than
// from a malformed reference (Match validates the reference first).
func TestExpectHardErrorsOnAspectMismatch(t *testing.T) {
	sig := testSig(t)
	sig.Aspect = "16:9"                                       // agrees with the reference (gr-clean.png, 960x540); only the shot disagrees
	d := &fakeDriver{capturePath: mismatchedAspectFixture(t)} // 16:10 shot - cannot be judged
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "expect:cp"}}}
	err := RunRoute(d, r, RunOptions{Checkpoints: map[string]screendetect.Signature{"cp": sig}})
	if !errors.Is(err, screendetect.ErrAspectMismatch) {
		t.Fatalf("want ErrAspectMismatch, got %v", err)
	}
}

// dismiss: keeps the OPPOSITE policy to expect:. A missed guard costs a
// retry; a missed checkpoint costs a wrong number.
func TestDismissSkipsOnAspectMismatch(t *testing.T) {
	sig := testSig(t)
	sig.Aspect = "16:9" // agrees with the reference (gr-clean.png, 960x540); only the shot disagrees
	sig.Dismiss = "btn:a"
	d := &fakeDriver{capturePath: mismatchedAspectFixture(t)} // 16:10 shot - cannot be judged
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "dismiss:cp"}}}
	if err := RunRoute(d, r, RunOptions{Modals: map[string]screendetect.Signature{"cp": sig}}); err != nil {
		t.Fatalf("dismiss must SKIP an unjudgeable guard, not fail the route: %v", err)
	}
	if len(d.sent) != 0 {
		t.Errorf("a skipped guard must send nothing, sent %v", d.sent)
	}
}

// dismiss: skips on ErrAspectMismatch but must NOT skip on
// ErrMalformedSignature — otherwise a typo'd aspect: value in a recipe would
// silently disable a modal guard instead of failing loud. Here the reference
// itself disagrees with the declared Aspect (an authoring bug), while the
// live shot is a perfectly good 16:9 capture, isolating this from the
// shot-only case covered by TestDismissSkipsOnAspectMismatch.
func TestDismissFailsOnMalformedSignature(t *testing.T) {
	sig := testSig(t)
	sig.Aspect = "16:9"
	sig.Reference = mismatchedAspectFixture(t) // 16:10 - disagrees with declared 16:9
	sig.Dismiss = "btn:a"
	d := &fakeDriver{capturePath: positiveFixture(t)} // shot itself is a fine 16:9 capture
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "dismiss:cp"}}}
	err := RunRoute(d, r, RunOptions{Modals: map[string]screendetect.Signature{"cp": sig}})
	if !errors.Is(err, screendetect.ErrMalformedSignature) {
		t.Fatalf("a malformed signature must FAIL the route, not skip the guard: got %v", err)
	}
	if len(d.sent) != 0 {
		t.Errorf("a failed guard must send nothing, sent %v", d.sent)
	}
}

// dismiss: must also skip when the shot's content box cannot be reliably
// detected (screendetect.ErrContentBoxUndetectable), for the same reason it
// skips on ErrAspectMismatch: a missed guard costs a retry, not a wrong
// number. No Aspect is set on sig here, isolating this from the aspect
// guard entirely — the skip must come from content-box detection alone.
// NormalizeTo is set to "content" because content-box normalization is now
// opt-in (see screendetect.Signature.NormalizeTo) — under the default
// ("frame"), Match never calls detectContentBox, so this fixture's one-sided
// border would never even be examined.
func TestDismissSkipsOnContentBoxUndetectable(t *testing.T) {
	sig := testSig(t)
	sig.Dismiss = "btn:a"
	sig.NormalizeTo = screendetect.NormalizeToContent
	d := &fakeDriver{capturePath: contentBoxUndetectableFixture(t)} // one-sided border - content box undetectable
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "dismiss:cp"}}}
	if err := RunRoute(d, r, RunOptions{Modals: map[string]screendetect.Signature{"cp": sig}}); err != nil {
		t.Fatalf("dismiss must SKIP an undetectable content box, not fail the route: %v", err)
	}
	if len(d.sent) != 0 {
		t.Errorf("a skipped guard must send nothing, sent %v", d.sent)
	}
}

func TestExpectUnknownSignatureIsError(t *testing.T) {
	d := &fakeDriver{capturePath: positiveFixture(t)}
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "expect:nope"}}}
	err := RunRoute(d, r, RunOptions{Checkpoints: map[string]screendetect.Signature{}})
	if err == nil {
		t.Fatal("an undeclared signature must error")
	}
}

func TestExpectRunsRecoveryThenSucceeds(t *testing.T) {
	// Fails first, then the driver flips to a matching shot after recovery runs.
	d := &fakeDriver{capturePath: negativeFixture(t), flipToOnSend: map[string]string{"btn:rb": positiveFixture(t)}}
	r := route.Route{Name: "t", Steps: []route.Step{{
		Token: "expect:cp", OnFail: []string{"btn:rb"}, Retries: 3,
	}}}
	if err := RunRoute(d, r, RunOptions{Checkpoints: map[string]screendetect.Signature{"cp": testSig(t)}}); err != nil {
		t.Fatalf("recovery should have rescued the checkpoint: %v", err)
	}
	if got := d.sent; len(got) != 1 || got[0] != "btn:rb" {
		t.Errorf("expected exactly one recovery send, got %v", got)
	}
}

func TestExpectFailsAfterRetriesExhausted(t *testing.T) {
	d := &fakeDriver{capturePath: negativeFixture(t)} // never matches
	r := route.Route{Name: "t", Steps: []route.Step{{
		Token: "expect:cp", OnFail: []string{"btn:rb"}, Retries: 2,
	}}}
	if err := RunRoute(d, r, RunOptions{Checkpoints: map[string]screendetect.Signature{"cp": testSig(t)}}); err == nil {
		t.Fatal("exhausted retries must fail the route")
	}
	if len(d.sent) != 2 {
		t.Errorf("want exactly 2 recovery attempts, got %d (%v)", len(d.sent), d.sent)
	}
}

func TestRunRoutePropagatesSendError(t *testing.T) {
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "btn:a"}}}
	d := &errDriver{}
	if err := RunRoute(d, r, RunOptions{}); err == nil {
		t.Fatal("RunRoute() = nil, but Send errored")
	}
}

type errDriver struct{}

func (errDriver) Send(string) error        { return errors.New("boom") }
func (errDriver) Shoot(string) error       { return nil }
func (errDriver) Capture() (string, error) { return "", nil }

// A driver whose Capture returns a queued sequence of fixture paths, and that
// records every Send, so a dismiss: step's screenshot->detect->dismiss->recheck
// can be driven deterministically from real fixtures.
type dismissDriver struct {
	shots []string // returned by successive Capture() calls
	i     int
	sent  []string
}

func (d *dismissDriver) Send(step string) error { d.sent = append(d.sent, step); return nil }
func (d *dismissDriver) Shoot(string) error     { return nil }
func (d *dismissDriver) Capture() (string, error) {
	if d.i >= len(d.shots) {
		return d.shots[len(d.shots)-1], nil // steady-state: keep returning the last
	}
	s := d.shots[d.i]
	d.i++
	return s, nil
}

// dismissModals uses screendetect's Task-1-tuned committed values (see
// screendetect/detect_test.go's testSig()), NOT the brief's original stale
// {0.37,0.27,0.62,0.45}/0.14 draft: at that wider region graphics-tab.png (no
// modal) scores 0.0803 and would falsely register as PRESENT, breaking
// TestRunRouteNoDismissWhenModalAbsent. The tighter region tuned in Task 1
// keeps a real margin between the modal-present and modal-absent fixtures.
func dismissModals(t *testing.T) map[string]screendetect.Signature {
	t.Helper()
	// Reuse screendetect's committed fixtures via a relative path from this package.
	base := filepath.Join("..", "screendetect", "testdata")
	return map[string]screendetect.Signature{
		"cd": {
			Name:      "cd",
			Reference: filepath.Join(base, "gr-clean.png"),
			Region:    [4]float64{0.40, 0.30, 0.59, 0.34},
			Threshold: 0.05,
			Dismiss:   "btn:a",
		},
	}
}

func TestRunRouteDismissesWhenModalPresent(t *testing.T) {
	base := filepath.Join("..", "screendetect", "testdata")
	// First Capture: modal present -> expect a btn:a; second Capture: cleared.
	d := &dismissDriver{shots: []string{
		filepath.Join(base, "gr-clean.png"),     // present
		filepath.Join(base, "graphics-tab.png"), // cleared after dismiss
	}}
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "dismiss:cd"}, {Token: "btn:x"}}}
	if err := RunRoute(d, r, RunOptions{Modals: dismissModals(t)}); err != nil {
		t.Fatalf("RunRoute: %v", err)
	}
	// Sends: btn:a (dismiss), then btn:x (the route's own step). Exactly one dismiss.
	if len(d.sent) != 2 || d.sent[0] != "btn:a" || d.sent[1] != "btn:x" {
		t.Errorf("sent = %v; want [btn:a btn:x]", d.sent)
	}
}

func TestRunRouteNoDismissWhenModalAbsent(t *testing.T) {
	base := filepath.Join("..", "screendetect", "testdata")
	d := &dismissDriver{shots: []string{filepath.Join(base, "graphics-tab.png")}} // no modal
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "dismiss:cd"}, {Token: "btn:x"}}}
	if err := RunRoute(d, r, RunOptions{Modals: dismissModals(t)}); err != nil {
		t.Fatalf("RunRoute: %v", err)
	}
	if len(d.sent) != 1 || d.sent[0] != "btn:x" {
		t.Errorf("sent = %v; want just [btn:x] (no dismiss)", d.sent)
	}
}

func TestRunRouteDismissStillPresentErrors(t *testing.T) {
	base := filepath.Join("..", "screendetect", "testdata")
	// Modal present on both Captures -> dismiss did not clear it -> error.
	d := &dismissDriver{shots: []string{
		filepath.Join(base, "gr-clean.png"),
		filepath.Join(base, "gr-retry.png"),
	}}
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "dismiss:cd"}, {Token: "btn:x"}}}
	if err := RunRoute(d, r, RunOptions{Modals: dismissModals(t)}); err == nil {
		t.Error("RunRoute() = nil; a modal that will not clear must fail the route, not press into it")
	}
}

func TestRunRouteUnknownModalNameErrors(t *testing.T) {
	d := &dismissDriver{shots: []string{"unused"}}
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "dismiss:typo"}}}
	if err := RunRoute(d, r, RunOptions{Modals: dismissModals(t)}); err == nil {
		t.Error("RunRoute() = nil for a dismiss step naming an unknown signature; want a route error")
	}
}

func TestRunRouteDismissSkippedWhenNoScreenshotBackend(t *testing.T) {
	// Capture returns "" (no screenshot backend) -> the guard degrades to a
	// skip, exactly like an unjudgeable aspect mismatch skips it. No error, no
	// dismiss.
	d := &dismissDriver{shots: []string{""}}
	r := route.Route{Name: "t", Steps: []route.Step{{Token: "dismiss:cd"}, {Token: "btn:x"}}}
	if err := RunRoute(d, r, RunOptions{Modals: dismissModals(t)}); err != nil {
		t.Fatalf("RunRoute: %v", err)
	}
	if len(d.sent) != 1 || d.sent[0] != "btn:x" {
		t.Errorf("sent = %v; want just [btn:x] (guard skipped, no dismiss)", d.sent)
	}
}
