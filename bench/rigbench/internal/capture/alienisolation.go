package capture

import (
	"encoding/csv"
	"fmt"
	"io"
	"strconv"
	"strings"
)

// alienIsolationRealFixture is the real, committed benchmark output this
// adapter is built and tested against (internal/capture/alienisolation_test.go):
// testdata/alien-isolation/benchmark-2560x1440-vsync-capped.csv. It is NOT a
// per-frame trace - see the Parse doc comment below.
const alienIsolationRealFixture = "testdata/alien-isolation/benchmark-2560x1440-vsync-capped.csv"

// alienFrametimeCol and alienNameCol are the Alien: Isolation benchmark CSV's
// header names (real fixture, CRLF line endings):
//
//	Average Frame Time(ms),Min Frame Time(ms),Average FPS,Max FPS,Benchmark Name
//
// Matched by NAME, not fixed column offset - the standing rule (see
// mangohud.go, cyberpunk.go): a game patch could reorder or add columns.
const (
	alienFrametimeCol = "average frame time(ms)"
	alienNameCol      = "benchmark name"
)

// alienSummaryRowName marks the row that aggregates the whole run (it repeats
// the SAME Average Frame Time as the run's own scene rows in the real
// fixture, purely by coincidence of a vsync-capped benchmark - it is not a
// 6th scene and must not become a 6th Frame).
const alienSummaryRowName = "summary"

type alienIsolation struct{}

// NewAlienIsolation returns the adapter for Alien: Isolation's own
// benchmark-mode CSV output.
func NewAlienIsolation() Adapter { return alienIsolation{} }

func (alienIsolation) Name() string { return "alien-isolation" }

// Parse turns an Alien: Isolation benchmark CSV into a Trace.
//
// This is PER-SCENE AGGREGATE data, not a per-frame trace: the real fixture
// (alienIsolationRealFixture) reports one row per named scene (tessellation,
// lab_room_flyby, volumetric_light, large_shadowcaster, lab_room), each
// already averaged over however many real frames that scene actually ran,
// followed by a "Summary" row aggregating the whole run, then blank rows and
// an "Engine Settings" readback (one long line whose individual settings are
// CR-delimited, not comma-delimited - encoding/csv reads it as a harmless
// single-field row; see Parse's row-skipping below and the fixture's raw
// bytes). There is no per-frame trace anywhere in this format, so this
// adapter sets Aggregate=true (capture/trace.go) - metrics.Compute must skip
// every distribution figure (percentiles, lows, stutter, pacing, cap/regime
// detection) for the resulting Trace rather than fabricate one from 5 scene
// averages.
//
// One Frame is built per scene row: FrametimeMs is that scene's own Average
// Frame Time; TimeMs is the running cumulative sum of FrametimeMs, mirroring
// the convention documented in cyberpunk.go (Frames[i].TimeMs = elapsed time
// when "frame" i finished). The Summary row is deliberately excluded - it
// restates the run's own aggregate, not a 6th scene, and folding it in would
// double-count the run in FPSAvg. Blank rows and the Engine Settings
// rows are skipped because their Benchmark Name column is empty (blank rows,
// "Engine Settings" header) or the row is too short to have one at all (the
// CR-delimited settings blob, which encoding/csv - FieldsPerRecord=-1 - reads
// as a single-field row).
func (alienIsolation) Parse(r io.Reader) (Trace, error) {
	tr := Trace{Source: "alien-isolation", Aggregate: true, Extra: map[string][]float64{}}

	cr := csv.NewReader(r)
	cr.FieldsPerRecord = -1 // rows vary in width - see doc comment above
	all, err := cr.ReadAll()
	if err != nil {
		return tr, err
	}
	if len(all) == 0 {
		return tr, ErrUnknownHeader
	}
	header := all[0]
	rows := all[1:]

	ftCol, nameCol := -1, -1
	for i, name := range header {
		trimmed := strings.TrimSpace(name)
		if strings.EqualFold(trimmed, alienFrametimeCol) {
			ftCol = i
		}
		if strings.EqualFold(trimmed, alienNameCol) {
			nameCol = i
		}
	}
	if ftCol == -1 || nameCol == -1 {
		return tr, fmt.Errorf("%w: header %v", ErrUnknownHeader, header)
	}

	var cum float64
	for n, row := range rows {
		if len(row) <= ftCol || len(row) <= nameCol {
			continue // blank separator row, "Engine Settings" header, or the CR-delimited settings blob
		}
		name := strings.TrimSpace(row[nameCol])
		if name == "" || strings.EqualFold(name, alienSummaryRowName) {
			continue // blank row, or the run-level Summary aggregate (not a scene)
		}

		raw := strings.TrimSpace(row[ftCol])
		ft, err := strconv.ParseFloat(raw, 64)
		if err != nil {
			return tr, fmt.Errorf("row %d (%s): frametime %q: %w", n, name, raw, err)
		}

		cum += ft
		tr.Frames = append(tr.Frames, Frame{TimeMs: cum, FrametimeMs: ft})
	}

	return tr, nil
}
