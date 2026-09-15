// Package vision drives Cloudflare Workers AI vision models for the
// route-authoring/settings-mapper feature: an HTTP client, a per-session
// neuron budget, and a reader that classifies a game screen and extracts
// its settings via function-calling. It is the shared vision-read core the
// mapper (slice 1) and later route-authoring slices both import.
package vision

import (
	"errors"
	"fmt"
)

// ErrBudgetExceeded reports that a session spent past its neuron cap. The
// loop treats it as "stop and hand off what we have", never a silent retry.
var ErrBudgetExceeded = errors.New("vision: per-session neuron budget exceeded")

// Budget tracks Workers AI spend for one session in neurons (Cloudflare's
// billing unit). A cap <= 0 means unlimited.
type Budget struct {
	cap  int
	used int
}

// NewBudget returns a Budget capped at capNeurons (<= 0 = unlimited).
func NewBudget(capNeurons int) *Budget { return &Budget{cap: capNeurons} }

// Add records neurons of spend. It always records (so Used reflects reality
// even on the call that trips the cap) and returns ErrBudgetExceeded when the
// running total exceeds a positive cap.
func (b *Budget) Add(neurons int) error {
	b.used += neurons
	if b.cap > 0 && b.used > b.cap {
		return fmt.Errorf("%w: used %d of %d", ErrBudgetExceeded, b.used, b.cap)
	}
	return nil
}

// Used returns total neurons spent this session.
func (b *Budget) Used() int { return b.used }
