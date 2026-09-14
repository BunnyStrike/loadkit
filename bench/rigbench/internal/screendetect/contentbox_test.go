package screendetect

import (
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

// newSolid returns a w x h RGBA image filled entirely with c.
func newSolid(w, h int, c color.Color) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(img, img.Bounds(), &image.Uniform{C: c}, image.Point{}, draw.Src)
	return img
}

// fillRect paints r (in img's own pixel space) with c.
func fillRect(img *image.RGBA, r image.Rectangle, c color.Color) {
	draw.Draw(img, r, &image.Uniform{C: c}, image.Point{}, draw.Src)
}

// writePNG encodes img to a temp file and returns its path.
func writePNG(t *testing.T, img image.Image) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "img.png")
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

var (
	black   = color.RGBA{0, 0, 0, 255}
	bg      = color.RGBA{220, 220, 230, 255} // content background — well above the border threshold
	magenta = color.RGBA{220, 0, 220, 255}   // the "content" highlight patch used to prove alignment
)

// paintContentPattern fills box (in img's own pixel space) with bg, then
// paints a magenta highlight patch at a fixed fraction OF box. Two images
// with the same content box size (whatever their frame size or border) get
// the highlight patch at the same content-relative location, so cropping by
// content-relative fraction should read matching pixels regardless of how
// each frame padded or scaled that content.
func paintContentPattern(img *image.RGBA, box image.Rectangle) {
	fillRect(img, box, bg)
	w, h := box.Dx(), box.Dy()
	patch := image.Rect(
		box.Min.X+int(0.40*float64(w)), box.Min.Y+int(0.35*float64(h)),
		box.Min.X+int(0.60*float64(w)), box.Min.Y+int(0.55*float64(h)),
	)
	fillRect(img, patch, magenta)
}

// TestDetectContentBoxNoBorderIsFullBounds is the mandatory backward-
// compatibility case: an image with no near-black border must yield a
// content box equal to its own full bounds, so Region continues to be
// interpreted exactly as it always has for every existing signature and
// fixture (none of which have a border — verified against the committed
// testdata fixtures separately).
func TestDetectContentBoxNoBorderIsFullBounds(t *testing.T) {
	img := newSolid(300, 200, bg)
	paintContentPattern(img, img.Bounds())
	box, err := detectContentBox(img)
	if err != nil {
		t.Fatalf("detectContentBox: %v", err)
	}
	if box != img.Bounds() {
		t.Fatalf("no-border image: box = %v, want full bounds %v", box, img.Bounds())
	}
}

// TestDetectContentBoxFindsUniformInset builds a frame with a known,
// uniform black border on all four sides and checks detectContentBox
// recovers the exact inset content rectangle. The proportions mirror the
// measured field case (gamescope at the Steam Deck panel size on a 4K 16:9
// display): content covers noticeably less than the frame but well above
// the 50% plausibility floor, and content/frame aspect ratios match because
// the inset is uniform on both axes.
func TestDetectContentBoxFindsUniformInset(t *testing.T) {
	frame := image.Rect(0, 0, 200, 150)
	content := image.Rect(20, 15, 180, 135) // 160x120 inset, 64% of frame area, same 4:3 aspect
	img := newSolid(frame.Dx(), frame.Dy(), black)
	paintContentPattern(img, content)

	box, err := detectContentBox(img)
	if err != nil {
		t.Fatalf("detectContentBox: %v", err)
	}
	if box != content {
		t.Fatalf("box = %v, want %v", box, content)
	}
}

// TestDetectContentBoxDarkSceneRejected models the failure mode the
// plausibility check exists for: a scene that is mostly dark, with only a
// small bright patch, looks exactly like a huge border around tiny content.
// Rather than trust a tiny detected box, detectContentBox must fail closed
// with ErrContentBoxUndetectable — guessing here would silently compare
// against a bogus crop.
func TestDetectContentBoxDarkSceneRejected(t *testing.T) {
	frame := image.Rect(0, 0, 200, 150)
	// A bright patch covering under 10% of the frame area, surrounded by a
	// uniformly near-black "scene" on all sides.
	patch := image.Rect(70, 50, 130, 95)
	img := newSolid(frame.Dx(), frame.Dy(), black)
	fillRect(img, patch, bg)

	_, err := detectContentBox(img)
	if !errors.Is(err, ErrContentBoxUndetectable) {
		t.Fatalf("want ErrContentBoxUndetectable for a mostly-dark scene, got %v", err)
	}
}

// TestDetectContentBoxBelowAreaFloorRejected isolates the area-floor check:
// a content box that is perfectly CENTERED (so the symmetry check alone
// would pass) and whose aspect ratio matches the frame (so the aspect check
// alone would pass too) but whose area is well under contentBoxMinAreaFraction
// must still be rejected.
func TestDetectContentBoxBelowAreaFloorRejected(t *testing.T) {
	frame := image.Rect(0, 0, 200, 150)
	content := image.Rect(50, 45, 150, 105) // 100x60 = 6000px = 20% of 30000px frame area, centered, aspect 1.667 vs frame 1.333
	img := newSolid(frame.Dx(), frame.Dy(), black)
	paintContentPattern(img, content)

	_, err := detectContentBox(img)
	if !errors.Is(err, ErrContentBoxUndetectable) {
		t.Fatalf("want ErrContentBoxUndetectable for a box below the size floor, got %v", err)
	}
}

// TestDetectContentBoxOneSidedBandRejected is the symmetry-check regression
// test: a black band on only ONE side (never a real letterbox/pillarbox,
// which is always centered) must be rejected even though it can pass the
// area and aspect checks easily. Modeled directly on the case the coordinator
// measured against the shipped logic before this check existed: a 200px
// black panel docked to the left of a 960x540 frame (79.2% area, plausible
// aspect) was silently ACCEPTED and shifted Region's origin by 18.8% of
// frame width. Covers both axes: a left-only vertical band and a top-only
// horizontal band.
func TestDetectContentBoxOneSidedBandRejected(t *testing.T) {
	cases := []struct {
		name    string
		content image.Rectangle
	}{
		{"left-only panel", image.Rect(200, 0, 960, 540)}, // matches the coordinator's reproduction exactly
		{"top-only band", image.Rect(0, 120, 960, 540)},   // vertical analogue: a 120px dark top band
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			frame := image.Rect(0, 0, 960, 540)
			img := newSolid(frame.Dx(), frame.Dy(), black)
			paintContentPattern(img, c.content)

			_, err := detectContentBox(img)
			if !errors.Is(err, ErrContentBoxUndetectable) {
				t.Fatalf("want ErrContentBoxUndetectable for a one-sided border (%s), got %v", c.name, err)
			}
		})
	}
}

// TestDetectContentBoxUltrawideInsetAccepted proves the area floor's move to
// 30% actually serves the case it was lowered for: gamescope running at the
// Steam Deck panel size (1280x800, 16:10) pillarboxed onto a 32:9 ultrawide
// (5120x1440) leaves content at exactly 45.0% of frame area with a
// content/frame aspect ratio of 0.45 — both would have been rejected under
// the original 50% floor / factor-of-2 aspect bound. Scaled down 1/8 to keep
// the test image small: frame 640x180, content 288x180 (no vertical
// border — gamescope's own 800px height fills the ultrawide's 1440px
// exactly after scaling), symmetric 176px pillarbox on each side.
func TestDetectContentBoxUltrawideInsetAccepted(t *testing.T) {
	frame := image.Rect(0, 0, 640, 180)
	content := image.Rect(176, 0, 464, 180) // 288x180, 45.0% of frame area, symmetric pillarbox
	img := newSolid(frame.Dx(), frame.Dy(), black)
	paintContentPattern(img, content)

	box, err := detectContentBox(img)
	if err != nil {
		t.Fatalf("detectContentBox: %v", err)
	}
	if box != content {
		t.Fatalf("box = %v, want %v", box, content)
	}
}

// TestDetectContentBoxCenteredStripRejected is the aspect-factor regression
// test motivated by tightening contentBoxAspectRatioFactor from 4.0 to 3.0.
// A centered, symmetric, bright horizontal band at EXACTLY 30% of frame
// height (or its transpose, a vertical band at 30% of frame width) is a
// fade-to-black frame with a lit centered strip — not a letterbox — but it
// is perfectly centered (passes symmetry) and lands exactly on the area
// floor (passes area). Only the aspect-ratio check can catch it, and only
// because 3.0 is tight enough to: the horizontal band has a content/frame
// aspect ratio of 3.333 (frame is 540/162 = 3.333x wider, proportionally,
// than the band is tall) and the vertical band 0.300 — both outside a
// factor-of-3 window, whereas the previous factor of 4.0 (window
// [0.25, 4.0]) would have wrongly accepted the horizontal band.
func TestDetectContentBoxCenteredStripRejected(t *testing.T) {
	cases := []struct {
		name    string
		content image.Rectangle
	}{
		{"horizontal band, 30% of height", image.Rect(0, 189, 960, 351)}, // centered, ratio 3.333
		{"vertical band, 30% of width", image.Rect(336, 0, 624, 540)},    // centered, ratio 0.300
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			frame := image.Rect(0, 0, 960, 540)
			img := newSolid(frame.Dx(), frame.Dy(), black)
			paintContentPattern(img, c.content)

			_, err := detectContentBox(img)
			if !errors.Is(err, ErrContentBoxUndetectable) {
				t.Fatalf("want ErrContentBoxUndetectable for a centered strip (%s), got %v", c.name, err)
			}
		})
	}
}

// contentBoxSignature returns a Signature whose Region targets the magenta
// highlight patch paintContentPattern draws, expressed as a fraction of the
// content box exactly as paintContentPattern places it. NormalizeTo is
// explicitly "content": these tests exist to exercise content-box
// normalization, which is opt-in (NormalizeToFrame is the default). Every
// shot used against this signature in this file's tests is plain content
// with no dark-backdrop overlay — this is safe HERE only because the shots
// are controlled test fixtures with that guarantee, not because of anything
// about this signature's own subject; see Signature.NormalizeTo's doc
// comment for why the hazard is shot-dependent, not subject-dependent.
func contentBoxSignature(ref string) Signature {
	return Signature{
		Name:        "highlight_patch",
		Reference:   ref,
		Region:      [4]float64{0.40, 0.35, 0.60, 0.55},
		Threshold:   0.05,
		NormalizeTo: NormalizeToContent,
	}
}

// TestMatchNormalizesAcrossScalingChains is the product-goal test: a
// reference captured through a scaling chain that insets the real content
// inside a larger, letterboxed/pillarboxed frame must match a shot of the
// same content captured natively with no inset at all — a benchmark recipe
// authored on one machine (behind a scaling chain) must be usable on
// another (with none). Before content-box normalization, Region was
// fractional of the raw frame, so the reference's frame-relative fraction
// pointed at a different part of the content than the shot's — this test
// would have failed under the old whole-frame semantics.
func TestMatchNormalizesAcrossScalingChains(t *testing.T) {
	// Reference: captured through a 75%-scale inset chain, uniform ~12.5%
	// border on all sides — the same proportions as the measured gamescope
	// (Steam Deck panel size on a 4K 16:9 display) case in the task.
	refFrame := image.Rect(0, 0, 640, 360)
	refContent := image.Rect(80, 45, 560, 315) // 480x270 content, 16:9, inset 12.5% each side
	refImg := newSolid(refFrame.Dx(), refFrame.Dy(), black)
	paintContentPattern(refImg, refContent)
	refPath := writePNG(t, refImg)

	// Shot: the SAME content, captured natively at a different resolution
	// with no border at all — e.g. a Deck at its own native panel size.
	shotImg := newSolid(480, 270, bg)
	paintContentPattern(shotImg, shotImg.Bounds())
	shotPath := writePNG(t, shotImg)

	sig := contentBoxSignature(refPath)
	present, score, err := Match(shotPath, sig)
	if err != nil {
		t.Fatalf("Match: %v", err)
	}
	if !present {
		t.Fatalf("present = false (score %.4f > threshold %.4f): reference via a 75%%-inset chain did not match an unscaled shot of the same content", score, sig.Threshold)
	}
}

// TestMatchContentBoxUndetectableIsSentinelError proves Match surfaces
// ErrContentBoxUndetectable (rather than silently proceeding, or returning
// an opaque error) when a shot's content box cannot be trusted, and that it
// is distinguishable from the aspect sentinels via errors.Is.
func TestMatchContentBoxUndetectableIsSentinelError(t *testing.T) {
	refImg := newSolid(300, 200, bg)
	paintContentPattern(refImg, refImg.Bounds())
	refPath := writePNG(t, refImg)

	// A mostly-dark "shot" whose content box is undetectable.
	shotImg := newSolid(300, 200, black)
	fillRect(shotImg, image.Rect(100, 80, 160, 110), bg) // small patch, well under the area floor
	shotPath := writePNG(t, shotImg)

	sig := contentBoxSignature(refPath)
	_, _, err := Match(shotPath, sig)
	if !errors.Is(err, ErrContentBoxUndetectable) {
		t.Fatalf("want ErrContentBoxUndetectable, got %v", err)
	}
	if errors.Is(err, ErrAspectMismatch) || errors.Is(err, ErrMalformedSignature) {
		t.Fatalf("an undetectable content box must not also read as an aspect sentinel: %v", err)
	}
}

// TestSentinelErrorsAreMutuallyDistinguishable is a compact check that all
// three "cannot judge this signature" sentinels remain distinct via
// errors.Is across representative cases: an aspect mismatch on an otherwise
// perfectly good (no-border) shot must NOT read as a content-box error, and
// vice versa.
func TestSentinelErrorsAreMutuallyDistinguishable(t *testing.T) {
	sig := existingTestSignature(t)
	sig.Aspect = "16:9" // agrees with the (no-border) reference

	shot16x10 := makeTestImage(t, 1280, 800) // no border, but the WRONG aspect
	_, _, err := Match(shot16x10, sig)
	if !errors.Is(err, ErrAspectMismatch) {
		t.Fatalf("want ErrAspectMismatch, got %v", err)
	}
	if errors.Is(err, ErrContentBoxUndetectable) {
		t.Fatalf("a clean aspect mismatch must not also read as ErrContentBoxUndetectable: %v", err)
	}
}

// TestDetectContentBoxAcceptsCenteredDialogAsContent documents the hazard
// Signature.NormalizeTo's warning exists for: a centered dialog on a
// near-black backdrop is geometrically indistinguishable from a real
// pillarboxed render — it's symmetric (passes contentBoxSymmetryTolerance),
// a plausible size (passes contentBoxMinAreaFraction), and a plausible shape
// (passes contentBoxAspectRatioFactor) — so detectContentBox's plausibility
// checks, which correctly reject one-sided panels and fade-to-black strips
// elsewhere in this file, neither can nor do reject it. Proportioned like
// the case surfaced in review (a 70%-wide, 46%-tall centered dialog: 32.2%
// area, ~1.52 content/frame aspect ratio), scaled down for test speed. This
// is exactly why content-box normalization is opt-in (NormalizeToContent)
// rather than always-on: no threshold in this function can close this hole,
// only an authoring decision to not use "content" for a dialog/overlay
// signature can. TestMatchDefaultNormalizeToIgnoresContentBoxEntirely below
// proves that decision is actually load-bearing.
func TestDetectContentBoxAcceptsCenteredDialogAsContent(t *testing.T) {
	frame := image.Rect(0, 0, 400, 300)
	dialog := image.Rect(60, 81, 340, 219) // 280x138 = 70%x46% of frame, 32.2% area, ~1.52 aspect ratio — symmetric and plausible
	img := newSolid(frame.Dx(), frame.Dy(), black)
	paintContentPattern(img, dialog)

	box, err := detectContentBox(img)
	if err != nil {
		t.Fatalf("detectContentBox rejected a plausible centered dialog box (this test documents a HAZARD that this function cannot see, not asserting good behavior — if this now errors, re-check whether the hazard still exists): %v", err)
	}
	if box != dialog {
		t.Fatalf("box = %v, want %v (detectContentBox found something else — hazard scenario no longer reproduces as expected)", box, dialog)
	}
}

// TestMatchDefaultNormalizeToIgnoresContentBoxEntirely proves the actual
// safety property NormalizeTo's default provides against the hazard
// documented above: given a shot geometrically identical to a centered
// dialog on a near-black backdrop (the exact shape
// TestDetectContentBoxAcceptsCenteredDialogAsContent proves detectContentBox
// cannot refuse), Match with the default NormalizeTo (left unset) produces
// EXACTLY the score a raw frame-relative crop would — because that code path
// never calls detectContentBox at all, not because it happens to compute the
// right answer here. If this signature had been opted into
// NormalizeToContent instead, Region would have been silently normalized
// against the dialog's own bounds.
func TestMatchDefaultNormalizeToIgnoresContentBoxEntirely(t *testing.T) {
	frame := image.Rect(0, 0, 400, 300)
	dialog := image.Rect(60, 81, 340, 219) // same hazard geometry as above

	refImg := newSolid(frame.Dx(), frame.Dy(), black)
	paintContentPattern(refImg, dialog)
	refPath := writePNG(t, refImg)

	shotImg := newSolid(frame.Dx(), frame.Dy(), black)
	paintContentPattern(shotImg, dialog)
	shotPath := writePNG(t, shotImg)

	sig := Signature{
		Name:      "hazard",
		Reference: refPath,
		Region:    [4]float64{0.40, 0.35, 0.60, 0.55},
		Threshold: 0.05,
		// NormalizeTo deliberately left unset: this test is ABOUT the default.
	}

	present, score, err := Match(shotPath, sig)
	if err != nil {
		t.Fatalf("Match: %v", err)
	}

	// Compute the expected score by cropping against the RAW FRAME bounds
	// directly, bypassing Match and detectContentBox entirely, and assert
	// Match's default-mode score is identical to it.
	ref, err := decode(refPath)
	if err != nil {
		t.Fatal(err)
	}
	shot, err := decode(shotPath)
	if err != nil {
		t.Fatal(err)
	}
	refCrop, err := crop(ref, ref.Bounds(), sig.Region)
	if err != nil {
		t.Fatal(err)
	}
	shotCrop, err := crop(shot, shot.Bounds(), sig.Region)
	if err != nil {
		t.Fatal(err)
	}
	rb := refCrop.Bounds()
	wantScore := meanAbsDiff(refCrop, resize(shotCrop, rb.Dx(), rb.Dy()))

	if score != wantScore {
		t.Fatalf("default-NormalizeTo score = %.6f, want the raw-frame score %.6f — Match must not consult the content box at all under the default", score, wantScore)
	}
	if !present {
		t.Fatalf("present = false, want true (identical ref and shot): score %.4f", score)
	}
}
