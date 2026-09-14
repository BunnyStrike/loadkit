package capture

import (
	"bufio"
	"fmt"
	"io"
	"regexp"
	"strconv"
)

// sourceTimedemoExampleLine is the canonical console/stats-file output line a
// Source-engine `timedemo <demo> <statsfile>` run produces (Portal 2,
// Half-Life 2, Black Mesa, L4D2 all share this format - it is the engine's
// own benchmark-mode writer, not a hand MangoHud capture):
//
//	2400 frames 40.000 seconds 60.00 fps ( 16.67 ms/f) 5.234 fps variability
//
// i.e. "<N> frames <SECONDS> seconds <FPS> fps ( <MS> ms/f) <VAR> fps
// variability". Spacing between tokens can vary (the engine's own console
// formatting isn't perfectly consistent across builds/mods), and both the
// timedemo statsfile and a `-condebug` console.log may contain OTHER lines
// around it - sourceTimedemoPattern below matches only the fields this
// adapter needs and ignores everything else on the line and in the file.
const sourceTimedemoExampleLine = "2400 frames 40.000 seconds 60.00 fps ( 16.67 ms/f) 5.234 fps variability"

// sourceTimedemoPattern matches a timedemo result line and captures the frame
// count, elapsed seconds, and fps. It is deliberately loose on whitespace
// (\s+ between every token, optional space after "(") and case (case-
// insensitive) since it exists to tolerate real-world formatting drift, not
// to validate the line - but it still requires all three numbers and the
// "frames"/"seconds"/"fps" keywords in order, so it cannot match an
// unrelated line by accident.
var sourceTimedemoPattern = regexp.MustCompile(`(?i)(\d+)\s+frames\s+([0-9.]+)\s+seconds\s+([0-9.]+)\s+fps`)

type sourceTimedemo struct{}

// NewSourceTimedemo returns the adapter for a Source-engine `timedemo`
// result (statsfile or -condebug console.log).
func NewSourceTimedemo() Adapter { return sourceTimedemo{} }

func (sourceTimedemo) Name() string { return "source-timedemo" }

// Parse turns a Source-engine timedemo statsfile (or console.log) into a
// Trace.
//
// This is AGGREGATE data, not a per-frame trace: `timedemo` plays the whole
// demo as fast as possible and reports ONE average fps (+ a variability
// figure this adapter does not use) for the entire run - there is no
// per-frame series anywhere in the format. So, like the Alien: Isolation
// adapter (alienisolation.go), this adapter sets Aggregate=true
// (capture/trace.go) and builds a single Frame: metrics.Compute must skip
// every distribution figure (percentiles, lows, stutter, pacing, cap/regime
// detection) for the resulting Trace rather than fabricate one from a single
// number.
//
// The input is scanned line by line for sourceTimedemoPattern. A
// `-condebug` console.log can accumulate MULTIPLE timedemo results across
// separate runs appended to the same file - the LAST match wins, since it is
// the most recent run. If no line matches, this returns ErrUnknownHeader:
// never guess a number.
func (sourceTimedemo) Parse(r io.Reader) (Trace, error) {
	tr := Trace{Source: "source-timedemo", Aggregate: true, Extra: map[string][]float64{}}

	var lastFPS float64
	found := false

	sc := bufio.NewScanner(r)
	// Console logs can contain very long lines (chat spam, stack traces,
	// etc.) - grow the scanner's buffer well past bufio's 64KiB default so a
	// long unrelated line never truncates the scan before it reaches the
	// timedemo result.
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		m := sourceTimedemoPattern.FindStringSubmatch(sc.Text())
		if m == nil {
			continue
		}
		fps, err := strconv.ParseFloat(m[3], 64)
		if err != nil {
			continue // matched the shape but not a real number - keep scanning rather than fail on a fluke
		}
		lastFPS = fps
		found = true
	}
	if err := sc.Err(); err != nil {
		return tr, err
	}
	if !found {
		return tr, fmt.Errorf("%w: no timedemo result line found (want e.g. %q)", ErrUnknownHeader, sourceTimedemoExampleLine)
	}
	if lastFPS <= 0 {
		return tr, fmt.Errorf("%w: timedemo result reported %v fps", ErrUnknownHeader, lastFPS)
	}

	ftMs := 1000.0 / lastFPS
	tr.Frames = append(tr.Frames, Frame{TimeMs: ftMs, FrametimeMs: ftMs})

	return tr, nil
}
