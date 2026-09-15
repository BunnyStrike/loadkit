// Package capmap models the settings-mapper's output: a per-game graphics
// capabilities artifact carrying the verification_status trust vocabulary and
// the honesty-critical set. It is rigbench-local committed data (keyed by
// appid+build_id), consumed by couchrig/loadkit via the process/artifact
// contract — never a shared DB write. The same vocabulary is reused by the
// later route-authoring review gate.
package capmap

import (
	"os"
	"regexp"
	"strings"

	"gopkg.in/yaml.v3"
)

type VerificationStatus string

const (
	StatusConfirmed      VerificationStatus = "confirmed"
	StatusConflict       VerificationStatus = "conflict"
	StatusUnverified     VerificationStatus = "unverified"
	StatusUnread         VerificationStatus = "unread"
	StatusNeedsConfirm   VerificationStatus = "needs_confirm"
	StatusHumanConfirmed VerificationStatus = "human_confirmed"
)

// Setting is one graphics/display option and its trust state.
type Setting struct {
	Name        string             `yaml:"name"`
	MenuPath    string             `yaml:"menu_path,omitempty"`
	Type        string             `yaml:"type,omitempty"`
	Options     []string           `yaml:"options,omitempty"`
	Current     string             `yaml:"current"`
	ConfigValue string             `yaml:"config_value,omitempty"`
	Critical    bool               `yaml:"critical"`
	Status      VerificationStatus `yaml:"status"`
	Confidence  float64            `yaml:"confidence"`
	ConfirmedBy string             `yaml:"confirmed_by,omitempty"`
	ConfirmedAt string             `yaml:"confirmed_at,omitempty"`
}

// GameCapabilities is the committed per-game artifact, keyed by appid+build_id.
type GameCapabilities struct {
	AppID      string    `yaml:"appid"`
	BuildID    string    `yaml:"build_id"`
	Model      string    `yaml:"model"`
	CapturedAt string    `yaml:"captured_at"`
	Settings   []Setting `yaml:"settings"`
}

// criticalKeywords are the honesty-critical settings — a wrong read on any of
// these can invalidate a published number (the frame-gen/upscaler incident).
var criticalKeywords = []string{
	"frame generation", "frame gen", "framegen",
	"upscal", "dlss", "fsr", "xess", "super resolution",
	"vsync", "v-sync", "frame rate limit", "frame limit", "frame cap", "fps limit",
}

// resolutionMatcher matches "resolution" as a whole word (bounded by word boundaries).
var resolutionMatcher = regexp.MustCompile(`\bresolution\b`)

// IsCritical reports whether a setting name is honesty-critical.
func IsCritical(name string) bool {
	n := strings.ToLower(name)
	// Check substring keywords
	for _, k := range criticalKeywords {
		if strings.Contains(n, k) {
			return true
		}
	}
	// Check "resolution" as a whole word only
	if resolutionMatcher.MatchString(n) {
		return true
	}
	return false
}

// Trusted is true iff every critical setting is confirmed or human_confirmed.
func (g GameCapabilities) Trusted() bool {
	return len(g.CriticalUnresolved()) == 0
}

// CriticalUnresolved returns the indices of critical settings not yet
// confirmed/human_confirmed — exactly what the review gate must resolve.
func (g GameCapabilities) CriticalUnresolved() []int {
	var out []int
	for i, s := range g.Settings {
		if !s.Critical {
			continue
		}
		if s.Status != StatusConfirmed && s.Status != StatusHumanConfirmed {
			out = append(out, i)
		}
	}
	return out
}

func Load(path string) (GameCapabilities, error) {
	var g GameCapabilities
	b, err := os.ReadFile(path)
	if err != nil {
		return g, err
	}
	if err := yaml.Unmarshal(b, &g); err != nil {
		return g, err
	}
	return g, nil
}

func (g GameCapabilities) Save(path string) error {
	b, err := yaml.Marshal(g)
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o644)
}
