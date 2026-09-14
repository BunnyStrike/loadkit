//go:build !linux

package input

import (
	"fmt"
	"runtime"
)

var _ Backend = (*Uinput)(nil)

// Uinput is unavailable outside Linux - uinput is a Linux kernel facility
// with no equivalent this package implements elsewhere. This file exists so
// the package (and anything built against input.Uinput, e.g. a future route
// runner) still cross-compiles for windows/amd64 - one of the two
// non-Linux targets `make build-all` builds.
type Uinput struct{}

var errUinputUnsupported = fmt.Errorf(
	"input: uinput backend unsupported on this platform (GOOS=%s); uinput is Linux-only", runtime.GOOS)

// NewUinput always fails on a non-Linux platform, with a clear, actionable
// error rather than a panic or a silently-inert backend.
func NewUinput() (*Uinput, error) {
	return nil, errUinputUnsupported
}

func (u *Uinput) Name() string { return "uinput" }

func (u *Uinput) Key(KeyCode, int) error { return errUinputUnsupported }

func (u *Uinput) KeyDown(KeyCode) error { return errUinputUnsupported }

func (u *Uinput) KeyUp(KeyCode) error { return errUinputUnsupported }

func (u *Uinput) Button(Button, int) error { return errUinputUnsupported }

func (u *Uinput) Axis(Axis, float64, int) error { return errUinputUnsupported }

func (u *Uinput) MouseMoveAbs(int, int) error { return errUinputUnsupported }

func (u *Uinput) MouseClick(MouseButton, int) error { return errUinputUnsupported }

func (u *Uinput) MouseMoveRel(int, int) error { return errUinputUnsupported }

func (u *Uinput) MouseClickRel(MouseButton, int) error { return errUinputUnsupported }

func (u *Uinput) Wait(int) error { return errUinputUnsupported }

func (u *Uinput) Close() error { return errUinputUnsupported }
