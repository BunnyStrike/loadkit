package input

import (
	"fmt"
	"io"
	"time"
)

var _ Backend = (*Manual)(nil)

// Manual is a Backend that performs no real input. Instead it prints what a
// human operator should physically do and records the same sequence in
// Actions, so a route written once against Backend can be handed to a
// person when nothing is scripted for the title yet, or when a route keeps
// breaking and the fastest path to a result is running it by hand (plan
// §A4b).
type Manual struct {
	out     io.Writer
	sleep   func(time.Duration)
	Actions []string
}

// NewManual returns a Manual backend that prints each instruction to out.
// out may be nil to record Actions without printing (used by tests).
func NewManual(out io.Writer) *Manual {
	return &Manual{out: out, sleep: time.Sleep}
}

func (m *Manual) Name() string { return "manual" }

func (m *Manual) Key(code KeyCode, holdMs int) error {
	m.record(fmt.Sprintf("press KEY %s (hold %dms)", code, holdMs))
	return nil
}

// KeyDown and KeyUp print HOLD/RELEASE rather than reusing Key's "press"
// wording, so a chord (step.go's executeChord, which calls these directly)
// reads as a sequence a human can literally follow - e.g. for
// chord:shift_r+f12: "HOLD KEY ShiftR", "HOLD KEY F12", "RELEASE KEY F12",
// "RELEASE KEY ShiftR" reads as "hold Shift_R, tap F12, release Shift_R"
// even though it's just two generic methods called four times.
func (m *Manual) KeyDown(code KeyCode) error {
	m.record(fmt.Sprintf("HOLD KEY %s", code))
	return nil
}

func (m *Manual) KeyUp(code KeyCode) error {
	m.record(fmt.Sprintf("RELEASE KEY %s", code))
	return nil
}

// Button records a generic "press BUTTON <name>" for most buttons. The two
// triggers get their own wording ("pull the LEFT/RIGHT trigger (LT/RT)")
// because "press BUTTON TriggerLeft" would mislead a human replaying this
// by hand - a real LT/RT is squeezed, not pressed like a face button, and
// naming the physical trigger plus its familiar LT/RT abbreviation is what
// makes the instruction immediately actionable without cross-referencing
// Button's doc comment.
func (m *Manual) Button(b Button, holdMs int) error {
	switch b {
	case ButtonTriggerLeft:
		m.record(fmt.Sprintf("pull the LEFT trigger (LT) (hold %dms)", holdMs))
	case ButtonTriggerRight:
		m.record(fmt.Sprintf("pull the RIGHT trigger (RT) (hold %dms)", holdMs))
	default:
		m.record(fmt.Sprintf("press BUTTON %s (hold %dms)", b, holdMs))
	}
	return nil
}

func (m *Manual) Axis(a Axis, value float64, holdMs int) error {
	value = ClampAxis(value)
	m.record(fmt.Sprintf("move AXIS %s to %.2f (hold %dms, then release to neutral)", a, value, holdMs))
	return nil
}

func (m *Manual) MouseMoveAbs(x, y int) error {
	x = ClampAbs(x)
	y = ClampAbs(y)
	m.record(fmt.Sprintf("move MOUSE to abs (%d,%d)", x, y))
	return nil
}

func (m *Manual) MouseClick(b MouseButton, holdMs int) error {
	m.record(fmt.Sprintf("click MOUSE %s (hold %dms)", b, holdMs))
	return nil
}

// MouseMoveRel records a relative move rather than an absolute one -
// "rel (dx,dy)" distinguishes it at a glance from MouseMoveAbs's
// "to abs (x,y)" wording, which matters here since both may appear in the
// same Actions/printed transcript a human is replaying by hand.
func (m *Manual) MouseMoveRel(dx, dy int) error {
	m.record(fmt.Sprintf("move MOUSE rel (%d,%d)", dx, dy))
	return nil
}

// MouseClickRel mirrors MouseClick's wording, with "RELATIVE" called out so
// a human replaying the transcript knows this click belongs to the second
// mouse device (see MouseMoveRel), not the absolute pointer MouseClick
// drives.
func (m *Manual) MouseClickRel(b MouseButton, holdMs int) error {
	m.record(fmt.Sprintf("click RELATIVE MOUSE %s (hold %dms)", b, holdMs))
	return nil
}

func (m *Manual) Wait(ms int) error {
	m.record(fmt.Sprintf("wait %dms", ms))
	if m.sleep != nil {
		m.sleep(time.Duration(ms) * time.Millisecond)
	}
	return nil
}

func (m *Manual) Close() error {
	m.record("done - route complete")
	return nil
}

func (m *Manual) record(action string) {
	m.Actions = append(m.Actions, action)
	if m.out != nil {
		fmt.Fprintln(m.out, action)
	}
}
