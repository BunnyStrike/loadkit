// Package recipe loads per-workload instructions. Recipes are DATA, never Go:
// adding a workload is a data change, which is what makes community-contributed
// recipes possible later (spec §F).
package recipe

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"

	"gopkg.in/yaml.v3"
)

// Target is how to run one workload on one platform.
type Target struct {
	Command    []string          `yaml:"command"`
	Workdir    string            `yaml:"workdir"`
	Capture    string            `yaml:"capture"`    // mangohud | presentmon | none
	DurationS  int               `yaml:"duration_s"` // 0 = run to completion
	End        string            `yaml:"end"`        // exit | duration
	ScoreRegex string            `yaml:"score_regex"`
	ScoreUnit  string            `yaml:"score_unit"`
	Settings   map[string]string `yaml:"settings"`
}

// Recipe is one workload across platforms.
type Recipe struct {
	ID        string            `yaml:"id"`
	Kind      string            `yaml:"kind"` // synthetic | game_benchmark | game_route | compat_probe | micro
	Platforms map[string]Target `yaml:"platforms"`
}

// Load reads every *.yaml in dir.
func Load(dir string) (map[string]Recipe, error) {
	paths, err := filepath.Glob(filepath.Join(dir, "*.yaml"))
	if err != nil {
		return nil, err
	}
	out := map[string]Recipe{}
	for _, p := range paths {
		b, err := os.ReadFile(p)
		if err != nil {
			return nil, err
		}
		var r Recipe
		if err := yaml.Unmarshal(b, &r); err != nil {
			return nil, fmt.Errorf("recipe %s: %w", p, err)
		}
		if r.ID == "" {
			return nil, fmt.Errorf("recipe %s: missing id", p)
		}
		if len(r.Platforms) == 0 {
			return nil, fmt.Errorf("recipe %s: no platforms defined; it can never run", p)
		}
		out[r.ID] = r
	}
	return out, nil
}

// ansiEscapeRegex matches ANSI/VT100 escape sequences so ExtractScore can
// strip them before applying a recipe's score_regex. This is NOT a
// y-cruncher quirk: any tool that colourises its TTY output (most modern
// benchmark tools do) will otherwise defeat a naive regex, because the
// escape bytes sit right where a plain \s* expects whitespace - e.g.
// y-cruncher emits "Total Computation Time:     \x1b[01;33m0.608 seconds".
//
// We deliberately strip at parse time instead of asking the tool to disable
// colour. y-cruncher's own docs say colour should stay ON for competitive
// benchmarking, since disabling it can give small computations an unfair
// performance advantage - so a --no-colour flag would change what is being
// measured, not just how it looks. Do not "simplify" this by adding one.
//
// Matches the standard CSI form (ESC '[' + parameter bytes 0x30-0x3f +
// intermediate bytes 0x20-0x2f + a final byte 0x40-0x7e) and a bare ESC
// followed by a single character (e.g. ESC-M for reverse line feed).
// Compiled once at package init, not per call.
var ansiEscapeRegex = regexp.MustCompile("\x1b(?:\\[[0-9:;<=>?]*[ -/]*[@-~]|.)")

// stripANSI removes ANSI/VT100 escape sequences from s. See ansiEscapeRegex
// for why this happens instead of suppressing colour at the source.
func stripANSI(s string) string {
	return ansiEscapeRegex.ReplaceAllString(s, "")
}

// ExtractScore pulls a native score out of a workload's stdout. It reports
// false when no score was found - a missing score must never become 0.
func ExtractScore(t Target, output string) (float64, bool) {
	if t.ScoreRegex == "" {
		return 0, false
	}
	re, err := regexp.Compile(t.ScoreRegex)
	if err != nil {
		return 0, false
	}
	m := re.FindStringSubmatch(stripANSI(output))
	if len(m) < 2 {
		return 0, false
	}
	v, err := strconv.ParseFloat(m[1], 64)
	if err != nil {
		return 0, false
	}
	return v, true
}
