package capture

import (
	"regexp"
	"strconv"
	"strings"
)

// This file answers one question: what settings did the game ACTUALLY run at?
//
// Everywhere else in rigbench, a bundle's settings are what we ASKED for - the
// rung we wrote into the game's config before launching. Those are not the same
// thing, and when they diverge the bundle is wrong in the most dangerous way: it
// looks complete and reads plausibly.
//
// This is not hypothetical. Alien: Isolation was asked for 2560x1440 and its own
// result file recorded "FullScreen Resolution 30bpp=3840x2160", because the
// display had no 1440p mode and the game silently fell back. That run would have
// been published as a 1440p number measured at 4K. Games that self-report their
// settings hand us the means to catch it, so we check.

// reportedResolutionRe matches Alien: Isolation's "Engine Settings" readback,
// which the game appends to its own benchmark CSV as one long concatenated line.
// The 30bpp key is the one that tracks the actual fullscreen mode.
var reportedResolutionRe = regexp.MustCompile(`FullScreen Resolution 30bpp=(\d+x\d+)`)

// ReportedResolution extracts the resolution a game recorded in its OWN result
// file, as "WIDTHxHEIGHT".
//
// ok=false means "this format does not self-report a resolution" - which is a
// normal answer, not a failure. Only a format known to carry the readback can
// return true, so a caller can never mistake silence for agreement.
func ReportedResolution(format string, raw []byte) (string, bool) {
	switch format {
	case "alien-isolation":
		m := reportedResolutionRe.FindSubmatch(raw)
		if m == nil {
			return "", false
		}
		return string(m[1]), true
	case "superbench":
		m, ok := superbenchMetaFromRaw(raw)
		if !ok || m.ResolutionApplied == "" {
			return "", false
		}
		return m.ResolutionApplied, true
	}
	return "", false
}

// ReportedBuild returns the build id a result file says produced it, for
// formats that self-report one (superbench's meta build_id). ok is false for
// every other format and for a file whose meta cannot be read.
func ReportedBuild(format string, raw []byte) (string, bool) {
	if format != "superbench" {
		return "", false
	}
	m, ok := superbenchMetaFromRaw(raw)
	if !ok || strings.TrimSpace(m.BuildID) == "" {
		return "", false
	}
	return m.BuildID, true
}

// resTier maps "WIDTHxHEIGHT" (or an already-tiered string) to the height that
// identifies its tier, so a rung written as "2560x1440" and a readback of
// "2560x1440" compare equal, and a rung written as "1440p" still matches.
// Returns 0 when the value names no height we recognise.
func resTier(s string) int {
	v := strings.TrimSpace(strings.ToLower(s))
	if v == "" {
		return 0
	}
	if i := strings.IndexAny(v, "x×"); i >= 0 {
		if h, err := strconv.Atoi(strings.TrimSpace(v[i+1:])); err == nil {
			return h
		}
		return 0
	}
	switch v {
	case "1080p":
		return 1080
	case "1440p":
		return 1440
	case "4k", "2160p":
		return 2160
	}
	return 0
}

// SameResolution reports whether a requested resolution and a game's reported
// one describe the same thing. Comparison is by HEIGHT, matching how couchrig
// tiers resolutions, so "2560x1440" and "1440p" agree and an ultrawide collapses
// to the tier a reader compares by.
//
// Unrecognisable input on either side returns false: if we cannot tell whether
// they match, we have not verified anything, and the caller must treat that as a
// mismatch rather than wave it through.
func SameResolution(requested, reported string) bool {
	a, b := resTier(requested), resTier(reported)
	return a != 0 && a == b
}
