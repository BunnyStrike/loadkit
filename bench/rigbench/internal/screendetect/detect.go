// Package screendetect decides whether a known modal is on screen by comparing
// a fixed region of a screenshot against a committed reference crop. It is pure
// (no device calls) so it is unit-tested against real fixtures. No OCR: the
// project is CGO_ENABLED=0 with no new deps, and a color-count heuristic
// false-positives on Cyberpunk's red-heavy settings UI — a region/template
// match against the specific modal pixels is what distinguishes them.
package screendetect

import (
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/jpeg" // register decoders (fixtures + gamescopectl output)
	_ "image/png"
	"math"
	"os"
	"strconv"
	"strings"
)

// NormalizeToFrame is Signature.NormalizeTo's default: Region is fractional
// of the raw screenshot frame, exactly as this package behaved before
// content-box normalization existed. See Signature.NormalizeTo for why this,
// not NormalizeToContent, is the default.
const NormalizeToFrame = "frame"

// NormalizeToContent opts a Signature into content-box normalization: Region
// becomes fractional of the detected rendered content box (see
// detectContentBox) rather than the raw frame. See Signature.NormalizeTo.
const NormalizeToContent = "content"

// Signature is one modal's visual fingerprint. Region is fractional (0..1),
// interpreted per NormalizeTo; Reference is a screenshot showing the modal.
type Signature struct {
	Name      string
	Reference string
	Region    [4]float64 // x0,y0,x1,y1 as fractions of the frame or content box, per NormalizeTo
	Threshold float64    // present if normalized mean-abs-diff <= Threshold
	Dismiss   string     // input step that clears the modal, e.g. "btn:a"

	// NormalizeTo selects what Region's fractions are relative to: the raw
	// frame (NormalizeToFrame, "frame" — the default, used when empty) or the
	// detected content box (NormalizeToContent, "content" — see
	// detectContentBox). An unrecognized value is an authoring error.
	//
	// "frame" is the default, and every pre-existing signature (which
	// predates this field and leaves it empty) keeps behaving IDENTICALLY to
	// before content-box normalization was ever added — Match never even
	// calls detectContentBox in this mode, so the content-box hazard below
	// cannot touch it.
	//
	// "content" survives a reference and a shot being captured through
	// DIFFERENT scaling chains (e.g. a Deck-panel-sized render pillarboxed
	// onto a 4K TV vs. the same content captured natively) by mapping Region
	// against each image's own detected content box instead of its raw
	// frame.
	//
	// THE HAZARD IS SHOT-DEPENDENT, NOT SUBJECT-DEPENDENT — this is easy to
	// get wrong, so read carefully. It is NOT enough that the signature's own
	// subject is genuine, non-dialog game content: any centered, roughly
	// symmetric bright region on an otherwise dark frame is geometrically
	// indistinguishable from a pillarboxed render to detectContentBox, no
	// matter what that bright region actually is. A shot can contain one that
	// the signature's author never anticipated and has no control over — a
	// transient overlay, a fade-to-black transition, a dark scene the camera
	// happens to be in — at the exact moment a shot is captured. When that
	// happens, detectContentBox's plausibility checks (which exist precisely
	// to reject implausible borders) cannot refuse it, because it looks
	// exactly like a real one, and Region gets silently normalized against
	// THAT region's bounds instead of the frame. Verified directly: a
	// reference of genuine 4:3 pillarboxed content matched, with "content", a
	// SHOT of a completely different scene — a centered dialog on black —
	// present=true, score=0.0000; the same two images through the default
	// scored present=false, score=0.0977, correctly absent.
	//
	// Only opt a signature into "content" where you can guarantee every shot
	// it will ever be run against — not just the reference, and not just the
	// signature's intended subject — is free of dark-backdrop overlays,
	// fades, and dark scenes for its entire capture window. Set Threshold
	// defensively (tighter than you otherwise would) for any "content"
	// signature, since a mis-normalized shot does not score "somewhat
	// present" — it can score a perfect 0.0000, indistinguishable from a
	// true match at any threshold.
	NormalizeTo string

	// Aspect is the aspect ratio the Reference was captured at, as "W:H"
	// (e.g. "16:9"), checked against the same box Region is fractional of
	// (the frame, or the content box, per NormalizeTo). Region alone is
	// resolution-independent but NOT aspect-independent: the same fractional
	// box captures different content on 16:10 (Steam Deck, 1280x800) than on
	// 16:9. Empty means "do not check" — existing recipes predate this field
	// and must keep working. A mismatch makes the signature UNUSABLE, which is
	// distinct from "the modal is absent": Match returns ErrAspectMismatch so
	// each caller can apply its own policy (dismiss: skips, expect: fails).
	Aspect string
}

// ErrAspectMismatch reports that a signature cannot be judged against this
// screenshot because the shot's aspect ratio differs from the one the reference
// was captured at. It is NOT "the modal is absent" — a caller that treats it as
// absence is comparing misaligned crops and will silently draw wrong
// conclusions, which is the exact failure checkpoints exist to prevent.
var ErrAspectMismatch = errors.New("screendetect: signature aspect does not match screenshot aspect")

// ErrMalformedSignature reports that a signature's Reference image does not
// itself match the Aspect the signature declares - e.g. a reference captured
// on a 1280x800 Steam Deck (16:10) but authored with `aspect: "16:9"`. This is
// distinct from ErrAspectMismatch: ErrAspectMismatch means "this particular
// shot cannot be judged against an otherwise-trustworthy reference," while a
// malformed signature means the reference itself cannot be trusted — checking
// only the shot against the declared Aspect would let every shot of that wrong
// aspect pass the guard and get compared against a misaligned reference crop,
// which is exactly the silently-dead checkpoint expect: exists to prevent.
var ErrMalformedSignature = errors.New("screendetect: signature reference does not match its own declared aspect")

// ErrContentBoxUndetectable reports that detectContentBox could not reliably
// find the rendered content box in an image (reference or shot). Content-box
// detection has real failure modes — a genuinely dark game scene can read as
// a border, and some games paint black UI margins around the real content —
// so the detected box is validated (see validateContentBox) before Match
// trusts it. Like ErrAspectMismatch, this is NOT "the modal is absent": it
// means the signature cannot be judged against this image at all, and a
// caller that treats it as absence is comparing against a guess, not a
// detected box. It is distinguishable from ErrAspectMismatch and
// ErrMalformedSignature via errors.Is — content-box detection runs first, so
// it fires in place of either of those when the box itself is untrustworthy,
// but the three never combine in one error's chain.
var ErrContentBoxUndetectable = errors.New("screendetect: content box could not be reliably detected")

// aspectTolerance absorbs rounding in real capture sizes. The ratios in play are
// well separated (16:9 = 1.778, 16:10 = 1.600, 4:3 = 1.333), so a tight
// tolerance cannot confuse them.
const aspectTolerance = 0.02

// parseAspect turns "W:H" into W/H. An empty, malformed, or zero-height value is
// an error; callers treat empty as "no check" BEFORE calling this.
func parseAspect(s string) (float64, error) {
	w, h, ok := strings.Cut(s, ":")
	if !ok {
		return 0, fmt.Errorf("aspect %q: want W:H", s)
	}
	wf, err := strconv.ParseFloat(w, 64)
	if err != nil {
		return 0, fmt.Errorf("aspect %q: bad width: %w", s, err)
	}
	hf, err := strconv.ParseFloat(h, 64)
	if err != nil {
		return 0, fmt.Errorf("aspect %q: bad height: %w", s, err)
	}
	if wf <= 0 || hf <= 0 {
		return 0, fmt.Errorf("aspect %q: width and height must be positive", s)
	}
	return wf / hf, nil
}

// Match reports whether sig's modal is present in the screenshot at shotPath.
// It crops the same fractional Region from the reference and the shot —
// relative to each image's raw frame or its detected content box, per
// sig.NormalizeTo (see Signature.NormalizeTo) — resizes the shot crop to the
// reference crop's pixel size, and compares by normalized mean-absolute pixel
// difference (0..1). present = score <= sig.Threshold. An
// unreadable/undecodable image, an undetectable content box (NormalizeTo ==
// "content" only), an unrecognized NormalizeTo, or a zero-area region is an
// error, never a silent false — a detector that cannot see must not claim
// "no modal".
func Match(shotPath string, sig Signature) (present bool, score float64, err error) {
	ref, err := decode(sig.Reference)
	if err != nil {
		return false, 0, fmt.Errorf("reference %s: %w", sig.Reference, err)
	}
	shot, err := decode(shotPath)
	if err != nil {
		return false, 0, fmt.Errorf("shot %s: %w", shotPath, err)
	}

	// refBox/shotBox is what Region's fractions are interpreted against.
	var refBox, shotBox image.Rectangle
	switch sig.NormalizeTo {
	case "", NormalizeToFrame:
		// The default, and the ENTIRE pre-content-box-normalization behavior
		// of this package: Region is fractional of the raw frame, full stop.
		// detectContentBox is never called in this branch, so a signature
		// left at the default is completely unaffected by (and immune to)
		// the content-box detection hazard documented on
		// Signature.NormalizeTo — this is what makes "frame" safe as the
		// default for every existing signature with zero risk.
		refBox, shotBox = ref.Bounds(), shot.Bounds()
	case NormalizeToContent:
		// Opted in: normalize to the RENDERED CONTENT box, not the raw
		// frame. Fractional Region alone is resolution-independent but not
		// scale-independent: a scaling chain that letterboxes/pillarboxes
		// the actual game output inside a larger canvas (e.g. gamescope run
		// at the Steam Deck panel size, 1280x800, on a 4K 16:9 display —
		// which nests a 16:9 render inside a 16:10 surface and then
		// pillarboxes THAT surface again) shrinks and offsets the content
		// without changing the frame's own aspect ratio or introducing
		// visible border in a whole-frame Region mapping. Detecting the
		// content box in both images and mapping Region as a fraction of
		// that box, instead of the frame, is what makes a reference captured
		// through one scaling chain comparable to a shot from a completely
		// different one — see the DO NOT warning on Signature.NormalizeTo for
		// what this trades away.
		refBox, err = detectContentBox(ref)
		if err != nil {
			return false, 0, fmt.Errorf("reference %s: %w", sig.Reference, err)
		}
		shotBox, err = detectContentBox(shot)
		if err != nil {
			return false, 0, fmt.Errorf("shot %s: %w", shotPath, err)
		}
	default:
		return false, 0, fmt.Errorf("signature %s: unrecognized normalize_to %q (want %q or %q)",
			sig.Name, sig.NormalizeTo, NormalizeToFrame, NormalizeToContent)
	}

	if sig.Aspect != "" {
		want, err := parseAspect(sig.Aspect)
		if err != nil {
			return false, 0, fmt.Errorf("signature %s: %w", sig.Name, err)
		}
		// Compare against whichever box Region is fractional of — refBox and
		// shotBox are the frame itself under NormalizeToFrame (so this is
		// exactly the pre-content-box-normalization aspect check) or the
		// detected content box under NormalizeToContent, where the raw
		// frame's shape does not tell you what was actually rendered inside
		// it (the measured gamescope chain produces a 16:9 FRAME regardless
		// of content) and so would be the wrong thing to check.
		//
		// Check the REFERENCE first: a signature whose own reference
		// disagrees with its declared Aspect is malformed authoring data, not
		// a runtime "wrong shot" condition — checking only the shot would let
		// every shot of the wrong aspect pass this guard and get compared
		// against a misaligned reference crop (see ErrMalformedSignature).
		if refBox.Dy() == 0 {
			return false, 0, fmt.Errorf("signature %s: reference box has zero height", sig.Name)
		}
		refGot := float64(refBox.Dx()) / float64(refBox.Dy())
		if math.Abs(refGot-want) > aspectTolerance {
			return false, 0, fmt.Errorf("%w: signature %s declares aspect %s (%.3f), but its own reference %s is %dx%d (%.3f)",
				ErrMalformedSignature, sig.Name, sig.Aspect, want, sig.Reference, refBox.Dx(), refBox.Dy(), refGot)
		}
		if shotBox.Dy() == 0 {
			return false, 0, fmt.Errorf("signature %s: shot box has zero height", sig.Name)
		}
		got := float64(shotBox.Dx()) / float64(shotBox.Dy())
		if math.Abs(got-want) > aspectTolerance {
			return false, 0, fmt.Errorf("%w: signature %s wants %s (%.3f), shot is %dx%d (%.3f)",
				ErrAspectMismatch, sig.Name, sig.Aspect, want, shotBox.Dx(), shotBox.Dy(), got)
		}
	}
	refCrop, err := crop(ref, refBox, sig.Region)
	if err != nil {
		return false, 0, fmt.Errorf("reference region: %w", err)
	}
	shotCrop, err := crop(shot, shotBox, sig.Region)
	if err != nil {
		return false, 0, fmt.Errorf("shot region: %w", err)
	}
	rb := refCrop.Bounds()
	resized := resize(shotCrop, rb.Dx(), rb.Dy())
	score = meanAbsDiff(refCrop, resized)
	return score <= sig.Threshold, score, nil
}

func decode(path string) (image.Image, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	img, _, err := image.Decode(f)
	if err != nil {
		return nil, err
	}
	return img, nil
}

// crop returns the sub-image of img covered by the fractional region r,
// interpreted as fractions of box (the detected content box — see
// detectContentBox — or img.Bounds() when there is no border to strip).
// Errors on a region outside [0,1] (a hand-authored recipe typo, e.g. 1.4,
// would otherwise read zero pixels and mis-score silently) or a
// zero-or-negative-area region.
func crop(img image.Image, box image.Rectangle, r [4]float64) (image.Image, error) {
	if !(0 <= r[0] && r[0] < r[2] && r[2] <= 1 && 0 <= r[1] && r[1] < r[3] && r[3] <= 1) {
		return nil, fmt.Errorf("region %v out of [0,1] bounds or zero-area", r)
	}
	w, h := box.Dx(), box.Dy()
	x0 := box.Min.X + int(r[0]*float64(w))
	y0 := box.Min.Y + int(r[1]*float64(h))
	x1 := box.Min.X + int(r[2]*float64(w))
	y1 := box.Min.Y + int(r[3]*float64(h))
	if x1 <= x0 || y1 <= y0 {
		return nil, fmt.Errorf("zero-area region %v -> [%d,%d,%d,%d]", r, x0, y0, x1, y1)
	}
	out := image.NewRGBA(image.Rect(0, 0, x1-x0, y1-y0))
	for y := y0; y < y1; y++ {
		for x := x0; x < x1; x++ {
			out.Set(x-x0, y-y0, img.At(x, y))
		}
	}
	return out, nil
}

// borderLuminanceThreshold is the "near black" cutoff (0..1 luminance) below
// which a pixel counts as border/letterbox rather than content, when
// detectContentBox scans for rows/columns that are entirely at or below it.
// Real letterbox/pillarbox bars from a scaling chain render as solid,
// essentially pure black; game content, even in a dark scene, all but always
// has SOME pixels above this within a full-width row or full-height column
// (a HUD element, a light source, compression noise). ~4/255 gives a little
// slack for compression artifacts around a nominally (0,0,0) bar without
// being loose enough to eat into genuinely dark content.
const borderLuminanceThreshold = 4.0 / 255.0

// contentBoxSymmetryTolerance bounds how far a detected border's near side
// may differ from its far side — |left−right| as a fraction of frame width,
// |top−bottom| as a fraction of frame height — before the box is rejected.
// This is the check that actually distinguishes a scaling-chain letterbox
// from an unrelated black region: a genuine letterbox or pillarbox bar is
// symmetric BY CONSTRUCTION (it comes from scaling the same content and
// centering it inside a bigger canvas), whereas a one-sided black region — a
// UI panel docked to one edge, a window sitting on a black desktop — is not,
// even though it can easily pass an area or aspect-ratio check on its own.
// 3% of the relevant dimension absorbs off-by-a-few-pixel rounding in the
// row/column scan without being loose enough to accept a genuinely one-sided
// border.
const contentBoxSymmetryTolerance = 0.03

// contentBoxMinAreaFraction is the plausibility floor on how much of the
// frame area the detected content box may occupy before it is trusted. It is
// secondary to contentBoxSymmetryTolerance (a one-sided false border, the
// main failure mode, is caught by symmetry regardless of its area).
//
// READ contentBoxAspectRatioFactor'S COMMENT TOO: for a SINGLE-AXIS inset —
// a pure letterbox (only top/bottom bars) or pure pillarbox (only left/right
// bars) — area and aspect ratio are the same measurement in disguise
// (ratio == area, or ratio == 1/area, depending on which axis is inset), so
// contentBoxAspectRatioFactor's [1/3, 3] window already forces area >= 1/3
// (33.3%) for that geometry. This constant's nominal 30% floor is therefore
// UNREACHABLE — dead weight — for any single-axis inset; whether such a box
// is trusted is entirely decided by the aspect check, not this one.
//
// This floor earns its keep for TWO-AXIS insets, where both dimensions
// shrink together and the aspect ratio can stay close to 1 (comfortably
// inside the aspect window) while the area drops well below 33%: the
// measured gamescope chain (a 16:9 render letterboxed inside a 16:10
// surface, itself pillarboxed onto a 4K 16:9 output — both axes inset,
// ~56% area) is the real-world case this normalization exists for, and the
// failure mode contentBoxSymmetryTolerance CANNOT see — a genuinely dark
// scene with only a small, roughly-centred bright patch (a flashlight, a UI
// element) — converges to a small box that is fully symmetric by
// construction (the row/column scan closes in on it evenly from all four
// sides) and can have an aspect ratio near 1 regardless of its area. 30%
// rejects that patch while leaving room below the measured two-axis case.
const contentBoxMinAreaFraction = 0.30

// contentBoxAspectRatioFactor bounds how far the detected content box's
// aspect ratio may diverge from the raw frame's before it is rejected as
// implausible, as a final sanity net alongside contentBoxSymmetryTolerance
// (the primary discriminator). For a SINGLE-AXIS inset (pure letterbox or
// pure pillarbox) this ratio equals the box's area fraction (or its
// reciprocal — see contentBoxMinAreaFraction's comment), so this factor is
// also, in effect, THE area floor for that geometry: a factor of 3.0 means
// ratio (and so area, for single-axis insets) must stay within [1/3, 3.0] —
// i.e. >= 33.3%, tighter than contentBoxMinAreaFraction's nominal 30%.
//
// It must be wide enough to admit real ultrawide pillarboxing —
// gamescope's 1280x800 (16:10) content inset into a 5120x1440 (32:9) frame
// has a content/frame aspect ratio of 0.45 (~35% above the 1/3 bound —
// comfortable headroom) — and a narrower 4:3 content box in the same 32:9
// frame lands at 0.375 (only ~12% above the 1/3 bound — a real margin, but
// not a large one; do not read this case as having the same comfortable
// headroom as the ultrawide case above it) — but NOT so wide that it admits
// a centered, symmetric, but non-letterbox band: a fade-to-black frame with
// a lit horizontal band at exactly 30% of frame height is centered (passes
// symmetry) and exactly at contentBoxMinAreaFraction's nominal floor
// (passes area), with a content/frame aspect ratio of 3.333 — a factor of
// 4 (bound 0.25) would wrongly accept it. 3.0 (bound 0.333) sits between
// the two: it still admits both real ultrawide cases (0.45, 0.375), while
// rejecting the 3.333 band and its transpose (a 30% column, ratio 0.300).
const contentBoxAspectRatioFactor = 3.0

// luminance returns c's perceptual brightness normalized to 0..1 (ITU-R
// BT.601 luma weights), matching the 0..1 scale borderLuminanceThreshold is
// expressed in.
func luminance(c color.Color) float64 {
	r, g, b, _ := c.RGBA() // 16-bit channels, 0..0xffff
	return (0.299*float64(r) + 0.587*float64(g) + 0.114*float64(b)) / 0xffff
}

// detectContentBox finds the largest centred non-border region of img: the
// bounding box left after independently stripping, from each of the four
// edges, rows/columns that are entirely at or below borderLuminanceThreshold
// luminance ("near black"). This is how letterbox/pillarbox bars from a
// scaling chain appear — solid black rectangular bars along one or more
// edges — so peeling them off from each side independently recovers the
// actual rendered content whether the inset is horizontal, vertical, or
// both at once (as in the measured gamescope chain: a 16:9 render
// letterboxed inside a 16:10 surface which is itself pillarboxed onto a 4K
// 16:9 output).
//
// An image with no such border yields a box equal to the image's own
// bounds — this is what makes every existing, border-free fixture and
// signature behave identically to before content-box normalization existed.
//
// The detected box is validated (see validateContentBox) before being
// trusted: a genuinely dark scene, or a game that paints black UI margins
// around real content, can look exactly like a border. Guessing wrong here
// would silently feed Region a misaligned box, so a doubtful detection
// fails closed with ErrContentBoxUndetectable instead.
func detectContentBox(img image.Image) (image.Rectangle, error) {
	b := img.Bounds()
	if b.Dx() <= 0 || b.Dy() <= 0 {
		return image.Rectangle{}, fmt.Errorf("%w: zero-size image %v", ErrContentBoxUndetectable, b)
	}

	rowIsBorder := func(y int) bool {
		for x := b.Min.X; x < b.Max.X; x++ {
			if luminance(img.At(x, y)) > borderLuminanceThreshold {
				return false
			}
		}
		return true
	}
	colIsBorder := func(x int) bool {
		for y := b.Min.Y; y < b.Max.Y; y++ {
			if luminance(img.At(x, y)) > borderLuminanceThreshold {
				return false
			}
		}
		return true
	}

	top := b.Min.Y
	for top < b.Max.Y && rowIsBorder(top) {
		top++
	}
	bottom := b.Max.Y
	for bottom > top && rowIsBorder(bottom-1) {
		bottom--
	}
	left := b.Min.X
	for left < b.Max.X && colIsBorder(left) {
		left++
	}
	right := b.Max.X
	for right > left && colIsBorder(right-1) {
		right--
	}

	box := image.Rect(left, top, right, bottom)
	if err := validateContentBox(box, b); err != nil {
		return image.Rectangle{}, err
	}
	return box, nil
}

// validateContentBox rejects a detected box that fails any of the
// plausibility checks documented on contentBoxSymmetryTolerance,
// contentBoxMinAreaFraction, and contentBoxAspectRatioFactor, or that is
// empty/degenerate outright, returning ErrContentBoxUndetectable rather than
// letting a bogus box flow into Region mapping and silently compare
// misaligned crops. Symmetry is checked first: it is the check that actually
// tells a scaling-chain letterbox/pillarbox apart from an unrelated black
// region (a docked UI panel, a window on a black desktop), which the area
// and aspect checks alone cannot do — both are magnitude-only and cannot see
// which SIDE a border sits on.
func validateContentBox(box, frame image.Rectangle) error {
	if box.Dx() <= 0 || box.Dy() <= 0 {
		return fmt.Errorf("%w: detected box %v is empty or degenerate", ErrContentBoxUndetectable, box)
	}

	left := box.Min.X - frame.Min.X
	right := frame.Max.X - box.Max.X
	top := box.Min.Y - frame.Min.Y
	bottom := frame.Max.Y - box.Max.Y
	frameW, frameH := float64(frame.Dx()), float64(frame.Dy())
	if frameW > 0 {
		if diff := math.Abs(float64(left - right)); diff/frameW > contentBoxSymmetryTolerance {
			return fmt.Errorf("%w: detected box %v left/right border (%d/%d px) is not symmetric within frame %v (%.1f%% of width > %.0f%%; a real letterbox/pillarbox is symmetric, a UI panel is not)",
				ErrContentBoxUndetectable, box, left, right, frame, 100*diff/frameW, 100*contentBoxSymmetryTolerance)
		}
	}
	if frameH > 0 {
		if diff := math.Abs(float64(top - bottom)); diff/frameH > contentBoxSymmetryTolerance {
			return fmt.Errorf("%w: detected box %v top/bottom border (%d/%d px) is not symmetric within frame %v (%.1f%% of height > %.0f%%; a real letterbox/pillarbox is symmetric, a UI panel is not)",
				ErrContentBoxUndetectable, box, top, bottom, frame, 100*diff/frameH, 100*contentBoxSymmetryTolerance)
		}
	}

	frameArea := frameW * frameH
	boxArea := float64(box.Dx()) * float64(box.Dy())
	if frameArea <= 0 || boxArea/frameArea < contentBoxMinAreaFraction {
		return fmt.Errorf("%w: detected box %v covers %.1f%% of frame %v (want >= %.0f%%; likely a dark scene misread as border)",
			ErrContentBoxUndetectable, box, 100*boxArea/frameArea, frame, 100*contentBoxMinAreaFraction)
	}
	frameAspect := frameW / frameH
	boxAspect := float64(box.Dx()) / float64(box.Dy())
	ratio := boxAspect / frameAspect
	if ratio > contentBoxAspectRatioFactor || ratio < 1/contentBoxAspectRatioFactor {
		return fmt.Errorf("%w: detected box %v aspect %.3f is implausible next to frame %v aspect %.3f",
			ErrContentBoxUndetectable, box, boxAspect, frame, frameAspect)
	}
	return nil
}

// resize is a nearest-neighbour rescale to (w,h). Fidelity is irrelevant — we
// compare structure — so nearest-neighbour is enough and dependency-free.
func resize(img image.Image, w, h int) image.Image {
	b := img.Bounds()
	sw, sh := b.Dx(), b.Dy()
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		sy := b.Min.Y + y*sh/h
		for x := 0; x < w; x++ {
			sx := b.Min.X + x*sw/w
			out.Set(x, y, img.At(sx, sy))
		}
	}
	return out
}

// meanAbsDiff is the per-channel mean absolute difference over two equal-size
// images, normalized to 0..1. At().RGBA() returns 16-bit channels; dividing by
// 0xffff per channel keeps the result resolution-agnostic.
func meanAbsDiff(a, b image.Image) float64 {
	ab, bb := a.Bounds(), b.Bounds()
	w, h := ab.Dx(), ab.Dy()
	if bb.Dx() < w {
		w = bb.Dx()
	}
	if bb.Dy() < h {
		h = bb.Dy()
	}
	var sum float64
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			ar, ag, abl, _ := a.At(ab.Min.X+x, ab.Min.Y+y).RGBA()
			br, bg, bbl, _ := b.At(bb.Min.X+x, bb.Min.Y+y).RGBA()
			sum += absdiff(ar, br) + absdiff(ag, bg) + absdiff(abl, bbl)
		}
	}
	n := float64(w*h) * 3 * 0xffff
	if n == 0 {
		return 1
	}
	return sum / n
}

func absdiff(a, b uint32) float64 {
	if a > b {
		return float64(a - b)
	}
	return float64(b - a)
}
