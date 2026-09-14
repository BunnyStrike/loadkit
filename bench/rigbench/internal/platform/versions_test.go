package platform

import "testing"

func TestParseOSReleaseVersion(t *testing.T) {
	steamos := "NAME=\"SteamOS\"\nID=steamos\nVERSION_ID=\"3.6.19\"\nBUILD_ID=20240612.1\n"
	if got := parseOSReleaseVersion(steamos); got != "3.6.19" {
		t.Errorf("VERSION_ID: got %q want 3.6.19", got)
	}
	// BUILD_ID fallback when no VERSION_ID
	rolling := "NAME=\"Arch Linux\"\nID=arch\nBUILD_ID=rolling\n"
	if got := parseOSReleaseVersion(rolling); got != "rolling" {
		t.Errorf("BUILD_ID fallback: got %q want rolling", got)
	}
	if got := parseOSReleaseVersion("ID=nothing\n"); got != "" {
		t.Errorf("no version keys: got %q want empty", got)
	}
}

func TestParseMesaVersion(t *testing.T) {
	cases := []struct{ in, want string }{
		{"driverName      = radv\ndriverInfo      = Mesa 24.1.0-arch1.1 (LLVM 17.0.6)\n", "24.1.0-arch1.1"},
		{"OpenGL version string: 4.6 (Compat Profile) Mesa 23.3.6\n", "23.3.6"},
		{"driverInfo = Mesa 25.0.0\n", "25.0.0"},
		{"driverName = nvidia\ndriverInfo = 550.90.07\n", ""}, // no Mesa -> no version, not a wrong one
		{"", ""},
	}
	for _, c := range cases {
		if got := parseMesaVersion(c.in); got != c.want {
			t.Errorf("parseMesaVersion(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

// TestParseSteamOSBranchTrimsOutput pins the parse of `steamos-select-branch -c`,
// which prints the track followed by a newline. The track (rel/beta/preview/
// rc/bc) decides whether two numbers are comparable at all: a beta-track OS
// ships a different Mesa and different kernel patches than stable, so a number
// captured on beta must never be read as a stable-track result.
func TestParseSteamOSBranchTrimsOutput(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"beta\n", "beta"},
		{"rel\n", "rel"},
		{"  preview \n", "preview"},
		{"stable", "stable"},
	} {
		if got := parseSteamOSBranch(tc.in); got != tc.want {
			t.Errorf("parseSteamOSBranch(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// TestParseSteamOSBranchEmptyRatherThanInvented: on a non-SteamOS machine the
// command is absent and its output is empty. An empty branch means "unknown",
// and must never be defaulted to "stable" - guessing the track would be a
// fabricated provenance claim, which is the one thing this project exists to
// prevent.
func TestParseSteamOSBranchEmptyRatherThanInvented(t *testing.T) {
	for _, in := range []string{"", "   ", "\n", "\t\n "} {
		if got := parseSteamOSBranch(in); got != "" {
			t.Errorf("parseSteamOSBranch(%q) = %q, want \"\" (never guess the track)", in, got)
		}
	}
}
