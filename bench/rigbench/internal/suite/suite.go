// Package suite defines a benchmark matrix - titles × presets × variants ×
// passes - and the run-set manifest that records how much of it completed.
//
// A suite is the video pipeline's unit of work ("the Games Revealed standard
// suite, v1"). It sits ABOVE the existing recipes, plans and ladders and
// does not replace them: a cell is executed by handing the merged settings to
// `rigbench gamerun` exactly as an operator would (a one-rung ladder for
// benchmark-driven titles, `--settings` for a fixed route). The suite only
// decides WHAT to run and records WHAT happened.
package suite

import (
	"fmt"
	"os"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// Suite is one suites/<id>.yaml.
type Suite struct {
	ID      string  `yaml:"id"`
	Version int     `yaml:"version"`
	Passes  int     `yaml:"passes"`
	Titles  []Title `yaml:"titles"`
}

// Title is one game in the matrix.
type Title struct {
	ID    string `yaml:"id"`    // recipe id
	Label string `yaml:"label"` // display name; null in records when empty
	Tier  string `yaml:"tier"`  // A | B | C

	// Presets and Variants are named settings maps; a cell's settings are
	// preset ∪ variant (variant wins on a clash). Names are sorted for a
	// deterministic cell order.
	Presets  map[string]map[string]string `yaml:"presets"`
	Variants map[string]map[string]string `yaml:"variants"`

	// Flags are forwarded to `rigbench gamerun` verbatim - the recipe's own
	// contract (e.g. --curated-is-mine for a fixed route). Kept explicit
	// rather than inferred so a suite file is a complete statement of how a
	// cell was invoked.
	Flags []string `yaml:"flags"`

	// CompatOnly marks a tier-C title: every cell is recorded as blocked
	// with reason compat_only and nothing is launched.
	CompatOnly bool `yaml:"compat_only"`

	// Passes overrides the suite's pass count for this title (0 = inherit).
	Passes int `yaml:"passes"`

	Notes string `yaml:"notes"`
}

// Cell is one (title, preset, variant) coordinate with its merged settings.
type Cell struct {
	Title    Title
	Preset   string
	Variant  string
	Settings map[string]string
	Passes   int
}

// Key is the cell's stable identifier within a suite.
func (c Cell) Key() string { return c.Title.ID + "/" + c.Preset + "/" + c.Variant }

// Slug is a filesystem-safe form of Key.
func (c Cell) Slug() string { return c.Title.ID + "-" + c.Preset + "-" + c.Variant }

// SettingsFlag renders the merged settings as gamerun's --settings value.
func (c Cell) SettingsFlag() string {
	keys := make([]string, 0, len(c.Settings))
	for k := range c.Settings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, k+"="+c.Settings[k])
	}
	return strings.Join(parts, ",")
}

// Load reads and validates a suite file.
func Load(path string) (Suite, error) {
	var s Suite
	b, err := os.ReadFile(path)
	if err != nil {
		return s, err
	}
	if err := yaml.Unmarshal(b, &s); err != nil {
		return s, fmt.Errorf("suite %s: %w", path, err)
	}
	if strings.TrimSpace(s.ID) == "" {
		return s, fmt.Errorf("suite %s: missing id", path)
	}
	if s.Version < 0 {
		return s, fmt.Errorf("suite %s: version must be >= 0", path)
	}
	if s.Passes < 1 {
		return s, fmt.Errorf("suite %s: passes must be >= 1", path)
	}
	if len(s.Titles) == 0 {
		return s, fmt.Errorf("suite %s: no titles", path)
	}
	seen := map[string]bool{}
	for i := range s.Titles {
		t := &s.Titles[i]
		if strings.TrimSpace(t.ID) == "" {
			return s, fmt.Errorf("suite %s: title %d has no id", path, i)
		}
		if seen[t.ID] {
			return s, fmt.Errorf("suite %s: title %q listed twice", path, t.ID)
		}
		seen[t.ID] = true
		switch t.Tier {
		case "", "A", "B", "C":
		default:
			return s, fmt.Errorf("suite %s: title %s: tier %q (want A|B|C)", path, t.ID, t.Tier)
		}
		if len(t.Presets) == 0 {
			t.Presets = map[string]map[string]string{"default": {}}
		}
		if len(t.Variants) == 0 {
			t.Variants = map[string]map[string]string{"default": {}}
		}
		for name := range t.Presets {
			if !safeName(name) {
				return s, fmt.Errorf("suite %s: title %s: preset name %q must be [A-Za-z0-9._-]", path, t.ID, name)
			}
		}
		for name := range t.Variants {
			if !safeName(name) {
				return s, fmt.Errorf("suite %s: title %s: variant name %q must be [A-Za-z0-9._-]", path, t.ID, name)
			}
		}
	}
	return s, nil
}

func safeName(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '_', r == '-':
		default:
			return false
		}
	}
	return true
}

// Cells expands the matrix in a deterministic order: titles as listed,
// presets sorted by name, variants sorted by name.
func (s Suite) Cells() []Cell {
	var out []Cell
	for _, t := range s.Titles {
		presets := sortedKeys(t.Presets)
		variants := sortedKeys(t.Variants)
		passes := s.Passes
		if t.Passes > 0 {
			passes = t.Passes
		}
		for _, p := range presets {
			for _, v := range variants {
				merged := map[string]string{}
				for k, val := range t.Presets[p] {
					merged[k] = val
				}
				for k, val := range t.Variants[v] {
					merged[k] = val
				}
				out = append(out, Cell{Title: t, Preset: p, Variant: v, Settings: merged, Passes: passes})
			}
		}
	}
	return out
}

func sortedKeys(m map[string]map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
