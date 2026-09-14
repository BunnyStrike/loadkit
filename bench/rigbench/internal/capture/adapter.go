package capture

import (
	"errors"
	"io"
)

// ErrUnknownHeader is returned when a log's header does not match any known
// layout. Callers must treat this as fatal: guessing column positions produces
// plausible wrong numbers, which is worse than no numbers.
var ErrUnknownHeader = errors.New("capture: unrecognised log header")

// Adapter turns a platform-specific capture log into a canonical Trace.
type Adapter interface {
	Name() string
	Parse(r io.Reader) (Trace, error)
}
