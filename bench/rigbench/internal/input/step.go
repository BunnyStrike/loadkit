package input

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// DefaultHoldMs is the press/release (or move-and-hold) duration a key,
// button, or axis step uses when its string omits an explicit duration -
// e.g. "key:enter" rather than "key:enter:200". Matches the harmless press
// duration input-selftest already uses (see selftest_linux.go's
// emitSelftestSequence) - not a new number invented for this feature.
const DefaultHoldMs = 80

// StepKind identifies which Backend method a Step invokes.
type StepKind int

const (
	StepKey StepKind = iota
	StepButton
	StepAxis
	StepWait
	StepChord
	StepMouse
	StepClick
	StepMouseRel
	StepClickRel
)

// Step is one parsed unit of the terse send-sequence syntax `rigbench input
// send` (and, eventually, a scripted route) uses:
//
//	key:enter          press+release a key (default hold)
//	key:down:200        ... holding 200ms
//	btn:a               press+release a gamepad button
//	btn:start:150
//	axis:lx:0.5:300     move an axis to 0.5 for 300ms, then return to neutral
//	chord:shift_r+f12   hold each key in order, brief hold, release in reverse order
//	wait:1500           do nothing for 1500ms
//	mouse:16000,8000    move the absolute pointer to (x,y), each in [0,PointerAbsRange]
//	click               press+release the left pointer button (default hold)
//	click:right:150     press+release the right pointer button, holding 150ms
//	mouserel:100,-50    move the RELATIVE mouse by (dx,dy) pixels (either may be negative)
//	clickrel            press+release the RELATIVE mouse's left button (default hold)
//	clickrel:right:150  press+release the RELATIVE mouse's right button, holding 150ms
//
// ParseStep/ParseSteps are the only constructors - there is deliberately no
// exported way to build a Step naming a key/button/axis/mouse button outside
// Backend's own fixed vocabulary (see input.go's KeyCode/Button/Axis/
// MouseButton), so a step string can never reach a Backend carrying a name
// it doesn't understand.
type Step struct {
	Kind        StepKind
	Key         KeyCode
	Button      Button
	Axis        Axis
	Chord       []KeyCode // ordered key list, press order (StepChord only)
	Value       float64   // axis target, -1.0..1.0 (StepAxis only)
	MouseX      int       // absolute pointer X, 0..PointerAbsRange (StepMouse only)
	MouseY      int       // absolute pointer Y, 0..PointerAbsRange (StepMouse only)
	MouseDX     int       // relative mouse delta X, pixels this frame, signed, unclamped (StepMouseRel only)
	MouseDY     int       // relative mouse delta Y, pixels this frame, signed, unclamped (StepMouseRel only)
	MouseButton MouseButton
	HoldMs      int    // key/button/click hold, axis hold-then-neutral, or chord hold-before-release (not StepWait, StepMouse, StepMouseRel)
	WaitMs      int    // wait duration (StepWait only)
	raw         string // original step text, for logging/error messages
}

// Raw returns the original step string, exactly as given on the command
// line or in a route file.
func (s Step) Raw() string { return s.raw }

// Describe formats the step for progress output. `rigbench input send`
// prints this immediately before calling Execute, so a failure mid-sequence
// is locatable by reading the transcript rather than inferred from a single
// final error.
func (s Step) Describe() string {
	switch s.Kind {
	case StepKey:
		return fmt.Sprintf("key %s (hold %dms)", s.Key, s.HoldMs)
	case StepButton:
		return fmt.Sprintf("btn %s (hold %dms)", s.Button, s.HoldMs)
	case StepAxis:
		return fmt.Sprintf("axis %s -> %.2f (hold %dms, then neutral)", s.Axis, s.Value, s.HoldMs)
	case StepWait:
		return fmt.Sprintf("wait %dms", s.WaitMs)
	case StepChord:
		return fmt.Sprintf("chord %s (hold %dms, release in reverse order)", chordDescribe(s.Chord), s.HoldMs)
	case StepMouse:
		return fmt.Sprintf("mouse -> (%d,%d)", s.MouseX, s.MouseY)
	case StepClick:
		return fmt.Sprintf("click %s (hold %dms)", s.MouseButton, s.HoldMs)
	case StepMouseRel:
		return fmt.Sprintf("mouserel -> (%d,%d)", s.MouseDX, s.MouseDY)
	case StepClickRel:
		return fmt.Sprintf("clickrel %s (hold %dms)", s.MouseButton, s.HoldMs)
	default:
		return s.raw
	}
}

// chordDescribe joins a chord's keys with "+" for logging, e.g. "ShiftR+F12".
func chordDescribe(keys []KeyCode) string {
	names := make([]string, len(keys))
	for i, k := range keys {
		names[i] = k.String()
	}
	return strings.Join(names, "+")
}

// Execute runs the step against b.
func (s Step) Execute(b Backend) error {
	switch s.Kind {
	case StepKey:
		return b.Key(s.Key, s.HoldMs)
	case StepButton:
		return b.Button(s.Button, s.HoldMs)
	case StepAxis:
		return b.Axis(s.Axis, s.Value, s.HoldMs)
	case StepWait:
		return b.Wait(s.WaitMs)
	case StepChord:
		return executeChord(b, s.Chord, s.HoldMs)
	case StepMouse:
		return b.MouseMoveAbs(s.MouseX, s.MouseY)
	case StepClick:
		return b.MouseClick(s.MouseButton, s.HoldMs)
	case StepMouseRel:
		return b.MouseMoveRel(s.MouseDX, s.MouseDY)
	case StepClickRel:
		return b.MouseClickRel(s.MouseButton, s.HoldMs)
	default:
		return fmt.Errorf("input: step %q has unknown kind %d", s.raw, s.Kind)
	}
}

// executeChord presses every key in keys down, in order (so a modifier
// named first is the one held "around" the rest), pauses holdMs, then
// releases them in reverse order - e.g. for [ShiftR, F12]: down ShiftR,
// down F12, [hold], up F12, up ShiftR. That reverse-release order is what
// makes a 2-key chord read as "hold the first key, tap the second" - see
// Manual's KeyDown/KeyUp doc comments for how that's rendered for a human.
//
// If a KeyDown call fails partway through, the keys already pressed are
// released (best-effort, in reverse) before returning the original error -
// a chord must not leave physical/virtual keys stuck down on a backend
// error.
func executeChord(b Backend, keys []KeyCode, holdMs int) error {
	pressed := 0
	for _, k := range keys {
		if err := b.KeyDown(k); err != nil {
			for i := pressed - 1; i >= 0; i-- {
				b.KeyUp(keys[i]) //nolint:errcheck // best-effort cleanup; the KeyDown error below is what's reported
			}
			return fmt.Errorf("chord: KeyDown(%s): %w", k, err)
		}
		pressed++
	}

	if err := b.Wait(holdMs); err != nil {
		for i := pressed - 1; i >= 0; i-- {
			b.KeyUp(keys[i]) //nolint:errcheck // best-effort cleanup; the Wait error below is what's reported
		}
		return fmt.Errorf("chord: hold: %w", err)
	}

	for i := len(keys) - 1; i >= 0; i-- {
		if err := b.KeyUp(keys[i]); err != nil {
			return fmt.Errorf("chord: KeyUp(%s): %w", keys[i], err)
		}
	}
	return nil
}

// ParseSteps parses every element of args as a Step, in order. An empty
// args is an error rather than a silent no-op sequence - running `rigbench
// input send` with no steps is almost certainly a forgotten argument, not
// an intentional empty route.
func ParseSteps(args []string) ([]Step, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("input: no steps given")
	}
	steps := make([]Step, 0, len(args))
	for i, a := range args {
		s, err := ParseStep(a)
		if err != nil {
			return nil, fmt.Errorf("input: step %d (%q): %w", i+1, a, err)
		}
		steps = append(steps, s)
	}
	return steps, nil
}

// ParseStep parses a single step string. See Step's doc comment for the
// syntax. A name that isn't one of Backend's known key/button/axis
// constants is a parse error naming every valid alternative - a step whose
// name is silently dropped or mapped to the wrong thing is worse than one
// that refuses to run at all.
func ParseStep(s string) (Step, error) {
	parts := strings.Split(s, ":")
	if parts[0] == "" {
		return Step{}, fmt.Errorf("empty step")
	}

	switch parts[0] {
	case "key":
		return parseKeyOrButtonStep(parts, s, true)
	case "btn":
		return parseKeyOrButtonStep(parts, s, false)
	case "axis":
		return parseAxisStep(parts, s)
	case "chord":
		return parseChordStep(parts, s)
	case "wait":
		return parseWaitStep(parts, s)
	case "mouse":
		return parseMouseStep(parts, s)
	case "click":
		return parseClickStep(parts, s)
	case "mouserel":
		return parseMouseRelStep(parts, s)
	case "clickrel":
		return parseClickRelStep(parts, s)
	default:
		return Step{}, fmt.Errorf("unknown step kind %q (want key, btn, axis, chord, wait, mouse, click, mouserel, or clickrel)", parts[0])
	}
}

func parseKeyOrButtonStep(parts []string, raw string, isKey bool) (Step, error) {
	kind := "btn"
	if isKey {
		kind = "key"
	}
	if len(parts) != 2 && len(parts) != 3 {
		return Step{}, fmt.Errorf("%s:<name>[:holdMs] takes 1 or 2 fields after %q, got %d", kind, kind, len(parts)-1)
	}
	name := parts[1]
	if name == "" {
		return Step{}, fmt.Errorf("%s: missing name", kind)
	}

	holdMs := DefaultHoldMs
	if len(parts) == 3 {
		ms, err := parseDurationMs(parts[2])
		if err != nil {
			return Step{}, fmt.Errorf("%s:%s: %w", kind, name, err)
		}
		holdMs = ms
	}

	if isKey {
		k, ok := keyByName(name)
		if !ok {
			return Step{}, fmt.Errorf("unknown key name %q; valid names: %s", name, strings.Join(keyNames(), ", "))
		}
		return Step{Kind: StepKey, Key: k, HoldMs: holdMs, raw: raw}, nil
	}
	b, ok := buttonByName(name)
	if !ok {
		return Step{}, fmt.Errorf("unknown button name %q; valid names: %s", name, strings.Join(buttonNames(), ", "))
	}
	return Step{Kind: StepButton, Button: b, HoldMs: holdMs, raw: raw}, nil
}

func parseAxisStep(parts []string, raw string) (Step, error) {
	if len(parts) != 4 {
		return Step{}, fmt.Errorf("axis:<name>:<value>:<holdMs> takes exactly 3 fields after \"axis\", got %d", len(parts)-1)
	}
	name, valueStr, msStr := parts[1], parts[2], parts[3]
	if name == "" {
		return Step{}, fmt.Errorf("axis: missing name")
	}

	a, ok := axisByName(name)
	if !ok {
		return Step{}, fmt.Errorf("unknown axis name %q; valid names: %s", name, strings.Join(axisNames(), ", "))
	}
	value, err := strconv.ParseFloat(valueStr, 64)
	if err != nil {
		return Step{}, fmt.Errorf("axis:%s: invalid value %q: not a number", name, valueStr)
	}
	// Reject out-of-range up front rather than silently clamping (as
	// ClampAxis does inside a Backend) - here the value came straight from
	// operator/route text, so an out-of-range number is far more likely a
	// typo than an intentional overshoot, and the point of this command is
	// catching that kind of mistake before it reaches real hardware.
	if value < -1 || value > 1 {
		return Step{}, fmt.Errorf("axis:%s: value %v out of range -1.0..1.0", name, value)
	}
	holdMs, err := parseDurationMs(msStr)
	if err != nil {
		return Step{}, fmt.Errorf("axis:%s: %w", name, err)
	}
	return Step{Kind: StepAxis, Axis: a, Value: value, HoldMs: holdMs, raw: raw}, nil
}

// parseChordStep parses "chord:<name>+<name>[+<name>...]" - see Step's doc
// comment. Every name is resolved against keyByNameMap before this returns
// a Step: an unknown name anywhere in the list fails the whole parse (and
// so the whole step), never producing a partial Step whose execution would
// press some keys and then error out on a name lookup - see ParseStep's
// own doc comment on why an unrecognised name is always a hard error here.
func parseChordStep(parts []string, raw string) (Step, error) {
	if len(parts) != 2 {
		return Step{}, fmt.Errorf("chord:<name>+<name>[+<name>...] takes exactly 1 field after \"chord\", got %d", len(parts)-1)
	}
	if parts[1] == "" {
		return Step{}, fmt.Errorf("chord: missing keys (want <name>+<name>[+<name>...], e.g. chord:shift_r+f12)")
	}

	names := strings.Split(parts[1], "+")
	if len(names) < 2 {
		return Step{}, fmt.Errorf("chord:%s: needs at least 2 keys separated by '+' (got 1); use key:%s for a single key", parts[1], names[0])
	}

	keys := make([]KeyCode, 0, len(names))
	for _, name := range names {
		if name == "" {
			return Step{}, fmt.Errorf("chord:%s: empty key name between '+' separators", parts[1])
		}
		k, ok := keyByName(name)
		if !ok {
			return Step{}, fmt.Errorf("chord:%s: unknown key name %q; valid names: %s", parts[1], name, strings.Join(keyNames(), ", "))
		}
		keys = append(keys, k)
	}
	return Step{Kind: StepChord, Chord: keys, HoldMs: DefaultHoldMs, raw: raw}, nil
}

func parseWaitStep(parts []string, raw string) (Step, error) {
	if len(parts) != 2 {
		return Step{}, fmt.Errorf("wait:<ms> takes exactly 1 field after \"wait\", got %d", len(parts)-1)
	}
	ms, err := parseDurationMs(parts[1])
	if err != nil {
		return Step{}, fmt.Errorf("wait: %w", err)
	}
	return Step{Kind: StepWait, WaitMs: ms, raw: raw}, nil
}

// parseMouseStep parses "mouse:<x>,<y>" - see Step's doc comment. x and y
// are each a whole number in [0, PointerAbsRange]; the comma-separated pair
// (rather than two more colon fields, e.g. "mouse:<x>:<y>") mirrors how a
// caller naturally writes a coordinate and keeps it visually distinct from
// the colon-delimited holdMs suffix other steps use.
func parseMouseStep(parts []string, raw string) (Step, error) {
	if len(parts) != 2 {
		return Step{}, fmt.Errorf("mouse:<x>,<y> takes exactly 1 field after \"mouse\", got %d", len(parts)-1)
	}
	coords := strings.Split(parts[1], ",")
	if len(coords) != 2 {
		return Step{}, fmt.Errorf("mouse:%s: want <x>,<y> (exactly one comma), got %d field(s)", parts[1], len(coords))
	}
	xStr, yStr := coords[0], coords[1]

	x, err := strconv.Atoi(xStr)
	if err != nil {
		return Step{}, fmt.Errorf("mouse:%s: invalid x %q: not a whole number", parts[1], xStr)
	}
	y, err := strconv.Atoi(yStr)
	if err != nil {
		return Step{}, fmt.Errorf("mouse:%s: invalid y %q: not a whole number", parts[1], yStr)
	}
	// Reject out-of-range up front rather than silently clamping (as
	// ClampAbs does inside a Backend) - see parseAxisStep's identical
	// reasoning: a step string came straight from operator/route text, so an
	// out-of-range number is far more likely a typo than an intentional
	// overshoot.
	if x < 0 || x > PointerAbsRange {
		return Step{}, fmt.Errorf("mouse:%s: x %d out of range 0..%d", parts[1], x, PointerAbsRange)
	}
	if y < 0 || y > PointerAbsRange {
		return Step{}, fmt.Errorf("mouse:%s: y %d out of range 0..%d", parts[1], y, PointerAbsRange)
	}
	return Step{Kind: StepMouse, MouseX: x, MouseY: y, raw: raw}, nil
}

// parseClickStep parses "click", "click:<button>", or
// "click:<button>:<holdMs>" - see Step's doc comment. Button defaults to
// left and holdMs to DefaultHoldMs, mirroring how key:/btn: default their
// own optional trailing fields.
func parseClickStep(parts []string, raw string) (Step, error) {
	if len(parts) < 1 || len(parts) > 3 {
		return Step{}, fmt.Errorf("click[:<button>[:holdMs]] takes 0 to 2 fields after \"click\", got %d", len(parts)-1)
	}

	button := MouseLeft
	if len(parts) >= 2 {
		if parts[1] == "" {
			return Step{}, fmt.Errorf("click: missing button name")
		}
		b, ok := mouseButtonByName(parts[1])
		if !ok {
			return Step{}, fmt.Errorf("unknown mouse button name %q; valid names: %s", parts[1], strings.Join(mouseButtonNames(), ", "))
		}
		button = b
	}

	holdMs := DefaultHoldMs
	if len(parts) == 3 {
		ms, err := parseDurationMs(parts[2])
		if err != nil {
			return Step{}, fmt.Errorf("click:%s: %w", parts[1], err)
		}
		holdMs = ms
	}

	return Step{Kind: StepClick, MouseButton: button, HoldMs: holdMs, raw: raw}, nil
}

// parseMouseRelStep parses "mouserel:<dx>,<dy>" - see Step's doc comment.
// Mirrors parseMouseStep's field layout (comma-separated pair) but the
// values are signed pixel DELTAS, not absolute coordinates: negative is a
// legitimate move (up or left), and there is no PointerAbsRange to bound
// them against - a relative device has no range, so any int delta is a
// well-formed step (MouseMoveRel/Uinput's wire format takes it unclamped).
func parseMouseRelStep(parts []string, raw string) (Step, error) {
	if len(parts) != 2 {
		return Step{}, fmt.Errorf("mouserel:<dx>,<dy> takes exactly 1 field after \"mouserel\", got %d", len(parts)-1)
	}
	coords := strings.Split(parts[1], ",")
	if len(coords) != 2 {
		return Step{}, fmt.Errorf("mouserel:%s: want <dx>,<dy> (exactly one comma), got %d field(s)", parts[1], len(coords))
	}
	dxStr, dyStr := coords[0], coords[1]

	dx, err := strconv.Atoi(dxStr)
	if err != nil {
		return Step{}, fmt.Errorf("mouserel:%s: invalid dx %q: not a whole number", parts[1], dxStr)
	}
	dy, err := strconv.Atoi(dyStr)
	if err != nil {
		return Step{}, fmt.Errorf("mouserel:%s: invalid dy %q: not a whole number", parts[1], dyStr)
	}
	return Step{Kind: StepMouseRel, MouseDX: dx, MouseDY: dy, raw: raw}, nil
}

// parseClickRelStep parses "clickrel", "clickrel:<button>", or
// "clickrel:<button>:<holdMs>" - see Step's doc comment. Mirrors
// parseClickStep field-for-field (button defaults to left, holdMs to
// DefaultHoldMs); the only difference is the Step it returns targets the
// relative mouse device (StepClickRel -> Backend.MouseClickRel) rather than
// the absolute pointer.
func parseClickRelStep(parts []string, raw string) (Step, error) {
	if len(parts) < 1 || len(parts) > 3 {
		return Step{}, fmt.Errorf("clickrel[:<button>[:holdMs]] takes 0 to 2 fields after \"clickrel\", got %d", len(parts)-1)
	}

	button := MouseLeft
	if len(parts) >= 2 {
		if parts[1] == "" {
			return Step{}, fmt.Errorf("clickrel: missing button name")
		}
		b, ok := mouseButtonByName(parts[1])
		if !ok {
			return Step{}, fmt.Errorf("unknown mouse button name %q; valid names: %s", parts[1], strings.Join(mouseButtonNames(), ", "))
		}
		button = b
	}

	holdMs := DefaultHoldMs
	if len(parts) == 3 {
		ms, err := parseDurationMs(parts[2])
		if err != nil {
			return Step{}, fmt.Errorf("clickrel:%s: %w", parts[1], err)
		}
		holdMs = ms
	}

	return Step{Kind: StepClickRel, MouseButton: button, HoldMs: holdMs, raw: raw}, nil
}

// parseDurationMs parses a non-negative integer millisecond duration. A
// step's timing field is never negative (there's no such thing as a
// negative hold or wait) and never fractional (it is fed straight into
// Backend as an int) - both are rejected here rather than left for a
// Backend implementation to interpret however it likes.
func parseDurationMs(s string) (int, error) {
	ms, err := strconv.Atoi(s)
	if err != nil {
		return 0, fmt.Errorf("invalid duration %q: not a whole number of milliseconds", s)
	}
	if ms < 0 {
		return 0, fmt.Errorf("invalid duration %q: must not be negative", s)
	}
	return ms, nil
}

// keyByNameMap is the step-syntax name for every KeyCode input.go defines.
// Kept a strict subset of keyEvdevCodes (codes.go) - see
// TestKeyNamesCoverAllKeyCodes, which fails if a KeyCode is ever added here
// without a name, or vice versa.
var keyByNameMap = map[string]KeyCode{
	"up":     KeyUp,
	"down":   KeyDown,
	"left":   KeyLeft,
	"right":  KeyRight,
	"enter":  KeyEnter,
	"escape": KeyEscape,
	"tab":    KeyTab,
	"space":  KeySpace,

	"f1":  KeyF1,
	"f2":  KeyF2,
	"f3":  KeyF3,
	"f4":  KeyF4,
	"f5":  KeyF5,
	"f6":  KeyF6,
	"f7":  KeyF7,
	"f8":  KeyF8,
	"f9":  KeyF9,
	"f10": KeyF10,
	"f11": KeyF11,
	"f12": KeyF12,

	"shift_l": KeyShiftL,
	"shift_r": KeyShiftR,
	"ctrl_l":  KeyCtrlL,
	"ctrl_r":  KeyCtrlR,
	"alt_l":   KeyAltL,
	"alt_r":   KeyAltR,
	"meta_l":  KeyMetaL,
	"meta_r":  KeyMetaR,

	"0": Key0,
	"1": Key1,
	"2": Key2,
	"3": Key3,
	"4": Key4,
	"5": Key5,
	"6": Key6,
	"7": Key7,
	"8": Key8,
	"9": Key9,

	"a": KeyA,
	"b": KeyB,
	"c": KeyC,
	"d": KeyD,
	"e": KeyE,
	"f": KeyF,
	"g": KeyG,
	"h": KeyH,
	"i": KeyI,
	"j": KeyJ,
	"k": KeyK,
	"l": KeyL,
	"m": KeyM,
	"n": KeyN,
	"o": KeyO,
	"p": KeyP,
	"q": KeyQ,
	"r": KeyR,
	"s": KeyS,
	"t": KeyT,
	"u": KeyU,
	"v": KeyV,
	"w": KeyW,
	"x": KeyX,
	"y": KeyY,
	"z": KeyZ,
}

func keyByName(name string) (KeyCode, bool) {
	k, ok := keyByNameMap[strings.ToLower(name)]
	return k, ok
}

func keyNames() []string { return sortedKeys(keyByNameMap) }

// buttonByNameMap is the step-syntax name for every Button input.go
// defines. lb/rb are the shoulder buttons (ButtonShoulderLeft/Right); lt/rt
// are the triggers (ButtonTriggerLeft/Right - see that type's doc comment
// in input.go for why a trigger parses as a Button, not an Axis, even
// though a real trigger is analog); dup/ddown/dleft/dright are the D-pad.
// See TestButtonNamesCoverAllButtons.
var buttonByNameMap = map[string]Button{
	"a":      ButtonA,
	"b":      ButtonB,
	"x":      ButtonX,
	"y":      ButtonY,
	"start":  ButtonStart,
	"select": ButtonSelect,
	"lb":     ButtonShoulderLeft,
	"rb":     ButtonShoulderRight,
	"lt":     ButtonTriggerLeft,
	"rt":     ButtonTriggerRight,
	"dup":    ButtonDPadUp,
	"ddown":  ButtonDPadDown,
	"dleft":  ButtonDPadLeft,
	"dright": ButtonDPadRight,
}

func buttonByName(name string) (Button, bool) {
	b, ok := buttonByNameMap[strings.ToLower(name)]
	return b, ok
}

func buttonNames() []string { return sortedKeys(buttonByNameMap) }

// axisByNameMap is the step-syntax name for every Axis input.go defines.
// lx/ly/rx/ry = left stick X/Y, right stick X/Y. See TestAxisNamesCoverAllAxes.
var axisByNameMap = map[string]Axis{
	"lx": AxisLeftX,
	"ly": AxisLeftY,
	"rx": AxisRightX,
	"ry": AxisRightY,
}

func axisByName(name string) (Axis, bool) {
	a, ok := axisByNameMap[strings.ToLower(name)]
	return a, ok
}

func axisNames() []string { return sortedKeys(axisByNameMap) }

// mouseButtonByNameMap is the step-syntax name for every MouseButton
// input.go defines. Both names parse successfully even though
// mouseButtonEvdevCodes (codes.go) currently only wires MouseLeft to a real
// evdev code - a parse error is about the step syntax being well-formed,
// not about whether the underlying device happens to support the button
// yet; MouseClick itself is what reports "unknown MouseButton" for
// MouseRight at execution time.
var mouseButtonByNameMap = map[string]MouseButton{
	"left":  MouseLeft,
	"right": MouseRight,
}

func mouseButtonByName(name string) (MouseButton, bool) {
	b, ok := mouseButtonByNameMap[strings.ToLower(name)]
	return b, ok
}

func mouseButtonNames() []string { return sortedKeys(mouseButtonByNameMap) }

// sortedKeys returns m's keys sorted, so an error message listing valid
// names is stable and readable rather than map-iteration-order random.
func sortedKeys[V any](m map[string]V) []string {
	names := make([]string, 0, len(m))
	for n := range m {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}
