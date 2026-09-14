// Package route models an input route: the ordered sequence of input steps that
// drives a game's menus to a benchmark (or quits it). Routes are DATA (YAML) so
// a route can be (re)authored against the screenshot loop without recompiling,
// and re-pinned when a game patch moves a menu.
package route

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"
)

// Step is one route step. A step is either a bare token (the common case) or a
// mapping carrying a checkpoint plus its own recovery actions. Recovery is
// per-step DATA rather than one global option because a real route has
// heterogeneous checkpoints: only a tab-seek wants btn:rb retried, and firing
// btn:rb at a failed confirm-dialog checkpoint would corrupt navigation instead
// of recovering it.
type Step struct {
	// Token is the input/wait/dismiss/expect token, e.g. "btn:a", "wait:400",
	// "dismiss:controller_disconnected", "expect:graphics_tab".
	Token string
	// OnFail are tokens sent, in order, after a failed checkpoint before
	// re-checking. Only meaningful for expect: steps.
	OnFail []string
	// Retries is how many recovery attempts to make before failing the route.
	// 0 (the default) means assert once and fail — recovery is opt-in, so a
	// checkpoint never silently loops.
	Retries int
}

// UnmarshalYAML accepts either a scalar ("btn:a") or a mapping
// ({expect: <name>, on_fail: [...], retries: N}).
func (s *Step) UnmarshalYAML(n *yaml.Node) error {
	if n.Kind == yaml.ScalarNode {
		return n.Decode(&s.Token)
	}
	var m struct {
		Expect  string   `yaml:"expect"`
		OnFail  []string `yaml:"on_fail"`
		Retries int      `yaml:"retries"`
	}
	if err := n.Decode(&m); err != nil {
		return err
	}
	// A mapping step with no expect: would parse cleanly and then do nothing —
	// the same silent-no-op class of bug this whole feature removes.
	if m.Expect == "" {
		return fmt.Errorf("route step at line %d: a mapping step must have an expect: key", n.Line)
	}
	if m.Retries < 0 {
		return fmt.Errorf("route step at line %d: retries must be >= 0, got %d", n.Line, m.Retries)
	}
	s.Token = "expect:" + m.Expect
	s.OnFail = m.OnFail
	s.Retries = m.Retries
	return nil
}

// Route is an ordered list of steps. Each step's Token is either an input
// vocabulary token (btn:a, chord:shift_r+f12) sent to the Driver via input cmd,
// a "wait:<ms>" token RunRoute intercepts and sleeps in-process (the Driver
// never sees it), a "dismiss:<name>" modal guard, or an "expect:<name>"
// checkpoint the runner asserts against a committed reference crop.
type Route struct {
	Name  string `yaml:"name"`
	Steps []Step `yaml:"steps"`
}

// Load reads a single .route.yaml.
func Load(path string) (Route, error) {
	var r Route
	b, err := os.ReadFile(path)
	if err != nil {
		return r, err
	}
	if err := yaml.Unmarshal(b, &r); err != nil {
		return r, fmt.Errorf("route %s: %w", path, err)
	}
	if r.Name == "" {
		return r, fmt.Errorf("route %s: missing name", path)
	}
	if len(r.Steps) == 0 {
		return r, fmt.Errorf("route %s: no steps", path)
	}
	return r, nil
}

// LoadDir reads every *.route.yaml in dir, keyed by route name.
func LoadDir(dir string) (map[string]Route, error) {
	paths, err := filepath.Glob(filepath.Join(dir, "*.route.yaml"))
	if err != nil {
		return nil, err
	}
	out := map[string]Route{}
	for _, p := range paths {
		r, err := Load(p)
		if err != nil {
			return nil, err
		}
		out[r.Name] = r
	}
	return out, nil
}

// IsExpect reports whether a step token is a checkpoint, returning the signature
// name the runner must look up. A bare "expect:" is not a valid checkpoint.
func IsExpect(step string) (string, bool) {
	if s, ok := strings.CutPrefix(step, "expect:"); ok && s != "" {
		return s, true
	}
	return "", false
}

// IsDismiss reports whether a step is a modal-dismiss guard, returning the
// modal signature name the runner must look up. An empty name (bare "dismiss:")
// is not a valid guard.
func IsDismiss(step string) (string, bool) {
	if s, ok := strings.CutPrefix(step, "dismiss:"); ok && s != "" {
		return s, true
	}
	return "", false
}

// Capture is a fixed_route's MEASURED window, parsed from a "capture:<sec>" or
// "capture:orbit:<sec>" step. Seconds is how long MangoHud logs while the camera
// holds (Orbit=false) or slowly orbits a fixed deflection (Orbit=true). This
// window is the ONLY part of a fixed_route that becomes the benchmark number;
// every other step is setup/teardown and is not measured.
type Capture struct {
	Seconds int
	Orbit   bool
}

// IsCapture parses a "capture:<sec>" / "capture:orbit:<sec>" step. ok is false
// for any non-capture step. A capture step that is malformed (non-integer or
// non-positive seconds) returns ok=true AND a non-nil error, so a typo like
// "capture:foo" fails LOUDLY rather than being silently treated as a
// non-capture step and dropping the entire measurement window from the run.
func IsCapture(step string) (Capture, bool, error) {
	rest, ok := strings.CutPrefix(step, "capture:")
	if !ok {
		return Capture{}, false, nil
	}
	var c Capture
	if r, isOrbit := strings.CutPrefix(rest, "orbit:"); isOrbit {
		c.Orbit = true
		rest = r
	}
	secs, err := strconv.Atoi(rest)
	if err != nil || secs <= 0 {
		return Capture{}, true, fmt.Errorf("capture step %q: want capture:<seconds> or capture:orbit:<seconds> with a positive integer", step)
	}
	c.Seconds = secs
	return c, true, nil
}

// SingleCapture finds the one measured window in a fixed_route's steps. A
// fixed_route MUST have exactly one capture step: zero means nothing is
// measured, more than one is ambiguous (which window is the number?). Returns
// the parsed Capture and its step index, or an error the runner surfaces before
// launching anything.
func SingleCapture(steps []Step) (Capture, int, error) {
	found := -1
	var cap Capture
	for i, s := range steps {
		c, isCap, err := IsCapture(s.Token)
		if err != nil {
			return Capture{}, -1, err
		}
		if !isCap {
			continue
		}
		if found != -1 {
			return Capture{}, -1, fmt.Errorf("a fixed_route must have exactly one capture step; found capture at step %d and %d", found, i)
		}
		found, cap = i, c
	}
	if found == -1 {
		return Capture{}, -1, fmt.Errorf("a fixed_route has no capture:<seconds> step; nothing would be measured")
	}
	return cap, found, nil
}
