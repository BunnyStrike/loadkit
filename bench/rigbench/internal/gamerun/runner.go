// Package gamerun drives a route through the input layer and runs the game-run
// executor loop. RunRoute executes a route's steps: wait: sleeps, dismiss:
// clears a modal guard (skipping when it cannot judge the screen), expect:
// asserts a checkpoint signature and hard-fails the route when it cannot
// judge the screen, and any other token is one input send.
package gamerun

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/route"
	"github.com/bunnystrike/rigbench/internal/screendetect"
)

// Driver is the seam the runner drives. On device it is backed by input cmd +
// gamescopectl screenshot; in tests it is faked.
type Driver interface {
	Send(step string) error   // execute one input token
	Shoot(label string) error // save a screenshot for evidence/authoring

	// Capture takes a screenshot and returns a path the caller can read back.
	// "" means no screenshot backend is available. dismiss: guards SKIP in that
	// case (a missed guard costs a retry); expect: checkpoints FAIL (a missed
	// checkpoint costs a wrong number, which is worse than no number).
	Capture() (path string, err error)
}

// RunOptions supply the signature tables a route's guards and checkpoints
// resolve against.
type RunOptions struct {
	// Modals maps a signature name (used by dismiss:<name>) to its signature.
	Modals map[string]screendetect.Signature
	// Checkpoints maps a signature name (used by expect:<name>) to its
	// signature. Kept separate from Modals because a modal carries a Dismiss
	// step and a checkpoint does not — merging them would make an undismissable
	// checkpoint look like a broken modal.
	Checkpoints map[string]screendetect.Signature
}

// RunRoute executes every step of r.
func RunRoute(d Driver, r route.Route, opts RunOptions) error {
	for i, step := range r.Steps {
		tok := step.Token
		switch {
		case strings.HasPrefix(tok, "wait:"):
			ms, err := strconv.Atoi(strings.TrimPrefix(tok, "wait:"))
			if err != nil {
				return fmt.Errorf("route %s step %d: bad wait %q", r.Name, i, tok)
			}
			time.Sleep(time.Duration(ms) * time.Millisecond)
		default:
			if name, ok := route.IsDismiss(tok); ok {
				if err := dismiss(d, name, opts); err != nil {
					return fmt.Errorf("route %s step %d: %w", r.Name, i, err)
				}
				continue
			}
			if name, ok := route.IsExpect(tok); ok {
				if err := expect(d, name, step, opts); err != nil {
					return fmt.Errorf("route %s step %d: %w", r.Name, i, err)
				}
				continue
			}
			if err := d.Send(tok); err != nil {
				return fmt.Errorf("route %s step %d (%s): %w", r.Name, i, tok, err)
			}
		}
	}
	return nil
}

// expect asserts that the named checkpoint signature is on screen, running the
// step's own recovery tokens between attempts.
//
// It NEVER degrades. dismiss: skips when it cannot see because a missed guard
// merely costs a retry; a missed checkpoint costs a WRONG NUMBER — the route
// drives on through menus it never confirmed and seals a hashed bundle around a
// measurement taken under unknown settings. A route that declares checkpoints
// must not be runnable unverified, so "no screenshot backend" and "signature
// not judgeable at this aspect ratio" are both hard errors.
func expect(d Driver, name string, step route.Step, opts RunOptions) error {
	sig, ok := opts.Checkpoints[name]
	if !ok {
		return fmt.Errorf("expect: no signature named %q in RunOptions.Checkpoints", name)
	}
	for attempt := 0; ; attempt++ {
		shot, err := d.Capture()
		if err != nil {
			return fmt.Errorf("expect %s: capture: %w", name, err)
		}
		if shot == "" {
			return fmt.Errorf("expect %s: no screenshot backend — a route with checkpoints cannot run unverified", name)
		}
		present, score, err := screendetect.Match(shot, sig)
		if err != nil {
			return fmt.Errorf("expect %s: %w", name, err)
		}
		if present {
			return nil
		}
		if attempt >= step.Retries {
			return fmt.Errorf("expect %s: not on screen after %d recovery attempt(s) (score %.4f > threshold %.4f)",
				name, attempt, score, sig.Threshold)
		}
		for _, rec := range step.OnFail {
			if ms, isWait := strings.CutPrefix(rec, "wait:"); isWait {
				n, cErr := strconv.Atoi(ms)
				if cErr != nil {
					return fmt.Errorf("expect %s: bad on_fail wait %q", name, rec)
				}
				time.Sleep(time.Duration(n) * time.Millisecond)
				continue
			}
			if sErr := d.Send(rec); sErr != nil {
				return fmt.Errorf("expect %s: on_fail %s: %w", name, rec, sErr)
			}
		}
	}
}

// dismiss screenshots the current screen, checks it against the named modal
// signature, and if the modal is present sends the signature's dismiss step,
// waits, and re-checks once. A modal still present after one dismiss is an
// error — better to fail the pass than to drive a state-dependent press (e.g.
// btn:x RUN BENCHMARK) into a focus-stealing modal. If the driver has no
// screenshot backend (Capture returns ""), the signature cannot be judged at
// this aspect ratio, or its content box cannot be reliably detected, the
// guard is SKIPPED rather than failing the route — the opposite policy to
// expect:, because a missed guard merely costs a retry.
func dismiss(d Driver, name string, opts RunOptions) error {
	sig, ok := opts.Modals[name]
	if !ok {
		return fmt.Errorf("dismiss: no signature named %q in RunOptions.Modals", name)
	}
	shot, err := d.Capture()
	if err != nil {
		return fmt.Errorf("dismiss %s: capture: %w", name, err)
	}
	if shot == "" {
		return nil // no screenshot backend — cannot detect; skip the guard
	}
	present, _, err := screendetect.Match(shot, sig)
	if errors.Is(err, screendetect.ErrAspectMismatch) || errors.Is(err, screendetect.ErrContentBoxUndetectable) {
		// Cannot judge this guard against this shot — either the aspect
		// doesn't match, or the content box itself couldn't be trusted (see
		// screendetect.ErrContentBoxUndetectable: a dark scene or an unusual
		// border shape). Skip it, exactly as a missing screenshot backend
		// skips it: a missed guard costs a retry, whereas a missed checkpoint
		// costs a wrong number.
		return nil
	}
	if err != nil {
		return fmt.Errorf("dismiss %s: detect: %w", name, err)
	}
	if !present {
		return nil
	}
	if err := d.Send(sig.Dismiss); err != nil {
		return fmt.Errorf("dismiss %s: send %s: %w", name, sig.Dismiss, err)
	}
	time.Sleep(1200 * time.Millisecond)
	shot2, err := d.Capture()
	if err != nil {
		return fmt.Errorf("dismiss %s: recapture: %w", name, err)
	}
	if shot2 == "" {
		return nil
	}
	// Deliberately does NOT apply the ErrAspectMismatch/ErrContentBoxUndetectable
	// skip here, unlike the first Match call above. That asymmetry is intentional:
	// at the first call there is no evidence the modal exists, so "cannot judge,
	// skip" costs at most a retry. Here we already know a modal was present and
	// sent its Dismiss input — "cannot judge, assume clear" would risk driving a
	// state-dependent press (e.g. btn:x RUN BENCHMARK) into a modal we know may
	// still be up, which is the exact hazard this function exists to prevent.
	stillPresent, _, err := screendetect.Match(shot2, sig)
	if err != nil {
		return fmt.Errorf("dismiss %s: re-detect: %w", name, err)
	}
	if stillPresent {
		return fmt.Errorf("dismiss %s: modal still present after sending %s", name, sig.Dismiss)
	}
	return nil
}
