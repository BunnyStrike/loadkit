// Package profile assembles a device+platform's scored result from the run
// index. A profile always names the baseline it was normalised against; a
// score without one is meaningless (spec §B3).
package profile

import (
	"errors"
	"fmt"
	"strings"

	"github.com/bunnystrike/rigbench/internal/plan"
	"github.com/bunnystrike/rigbench/internal/score"
	"github.com/bunnystrike/rigbench/internal/store"
)

// Profile is one device+platform's scored result.
type Profile struct {
	DeviceID           string                     `json:"device_id"`
	PlatformID         string                     `json:"platform_id"`
	BaselineDeviceID   string                     `json:"baseline_device_id"`
	BaselinePlatformID string                     `json:"baseline_platform_id"`
	Aggregates         map[string]score.Aggregate `json:"aggregates"`
	Axes               score.Axes                 `json:"axes"`
	RigIndex           float64                    `json:"rig_index"`
	ScoreModel         string                     `json:"score_model"`
	PowerSource        string                     `json:"power_source"`
}

// Build assembles a profile for one device+platform against a baseline.
// baseDeviceID/basePlatformID are required: a score without a stated
// baseline is meaningless - 100 means "equal to the baseline device",
// nothing more (spec §B3). Passing "" for either refuses rather than
// silently building an unanchored profile.
func Build(st *store.Store, deviceID, platformID, baseDeviceID, basePlatformID string,
	workloads []plan.Workload, opts score.Options) (Profile, error) {

	p := Profile{
		DeviceID: deviceID, PlatformID: platformID,
		BaselineDeviceID: baseDeviceID, BaselinePlatformID: basePlatformID,
		Aggregates: map[string]score.Aggregate{},
	}

	if baseDeviceID == "" || basePlatformID == "" {
		return p, fmt.Errorf("profile: baseline device/platform id required - a score without a named baseline is meaningless")
	}

	baseAgg := map[string]score.Aggregate{}
	for _, w := range workloads {
		// The baseline is selected with the SAME filter as the device under
		// test. A baseline scored under different settings would make the
		// comparison meaningless - which is the defect this whole change
		// exists to fix, so it must not be reintroduced on the baseline side.
		f := w.Filter()

		rows, _, err := st.SelectRuns(deviceID, platformID, w.ID, f)
		if err != nil {
			var none *store.NoPopulationError
			if errors.As(err, &none) {
				// No passes for this workload is the pre-existing "skip it"
				// case, not a failure: Build already tolerated a workload
				// with no rows.
				continue
			}
			// Ambiguity IS fatal here. score produces ONE profile, so a
			// workload whose population nobody chose makes the whole answer
			// meaningless - there is no honest partial result to return.
			return p, err
		}
		// SelectRuns returning without error guarantees rows is non-empty
		// (a population exists only because rows do), so unlike the old
		// RunsFor-backed code there is nothing left to guard here - except
		// PowerSource, which still needs assigning from the first row.
		p.Aggregates[w.ID] = score.Aggregate_(rows, opts)
		p.PowerSource = rows[0].Manifest.PowerSource

		brows, _, err := st.SelectRuns(baseDeviceID, basePlatformID, w.ID, f)
		if err != nil {
			var none *store.NoPopulationError
			if errors.As(err, &none) {
				continue
			}
			// Wrapped with the baseline's own device/platform: without this, an
			// AmbiguousPopulationError raised by THIS query reads identically to
			// one raised by the device-under-test query above, and a caller that
			// only prints err.Error() (see push.go's "rig_index omitted" warning)
			// tells the operator to inspect an index that isn't the one that was
			// actually ambiguous. %w keeps the chain intact, so errors.As at
			// push.go and runs.go still matches *store.AmbiguousPopulationError
			// through this wrap - push.go's call site is verified by
			// TestPushBaselineOnlyAmbiguousStillWarnsAndPublishes in
			// cmd/rigbench/push_test.go, and runs.go's by
			// TestScoreRefusesAmbiguousBaselineWith409 in
			// internal/uiserver/runs_test.go. profile_test.go's
			// TestBuildWrapsAmbiguousBaselineError only covers this package's
			// own errors.As match against Build's return value directly - it
			// does not drive either downstream call site.
			return p, fmt.Errorf("baseline %s/%s: %w", baseDeviceID, basePlatformID, err)
		}
		baseAgg[w.ID] = score.Aggregate_(brows, opts)
	}
	if len(p.Aggregates) == 0 {
		return p, noRunsError(st, deviceID, platformID)
	}

	p.Axes = score.ComputeAxes(p.Aggregates, baseAgg, 0, 0)
	p.RigIndex, p.ScoreModel = score.RigIndex(p.Axes)
	return p, nil
}

// noRunsError explains an empty result in the one way that is actionable.
//
// "no runs for device X platform Y" is true but reads as "your index is
// empty", and the far more common cause is that a platform id moved: it is
// derived from the OS, kernel, driver, Steam packaging and session type, so
// an OS update mints a new one and leaves the existing corpus under the old
// id. Listing what the index DOES hold turns a dead end into a next step.
//
// A store that is genuinely empty keeps the plain wording - listing nothing
// would be noise, and "the index holds runs for:" followed by nothing is
// worse than saying less.
//
// A failure to read the pairs is deliberately swallowed: this function is
// already on an error path, and replacing a real diagnosis with a secondary
// database error would lose the information the caller actually needs.
//
// This error reaches internal/uiserver/runs.go's handleScore, which forwards
// err.Error() verbatim as a 400 body on an unauthenticated loopback server -
// any page open in the operator's browser can read it (see server.go's
// authentication comments). That means the device/platform listing below is
// deliberately, not accidentally, reachable by an unauthenticated GET. It is
// judged acceptable: DeviceID/PlatformID are opaque 16-hex hashes with no
// semantic content of their own, Count is a bare integer, and GET /api/runs -
// already unauthenticated and already reachable - returns every indexed
// run's DeviceID and PlatformID individually, so this listing discloses no
// pairing GET /api/runs does not already make computable by counting rows.
// It does add pre-aggregated counts as a convenience the caller would
// otherwise have to compute client-side, which is why this is recorded
// rather than left unremarked (2026-08-09 whole-branch review, finding 4).
func noRunsError(st *store.Store, deviceID, platformID string) error {
	base := fmt.Sprintf("profile: no runs for device %s platform %s", deviceID, platformID)

	held, err := st.DevicePlatforms()
	if err != nil || len(held) == 0 {
		return errors.New(base)
	}

	var b strings.Builder
	b.WriteString(base)
	b.WriteString("; the index holds runs for:")
	for _, dp := range held {
		fmt.Fprintf(&b, "\n  %s / %s   %d runs", dp.DeviceID, dp.PlatformID, dp.Count)
	}
	b.WriteString("\na platform id changes when the OS, kernel, driver, Steam packaging or " +
		"session type changes - name a device/platform pair from the list above explicitly " +
		"to score an existing corpus (the CLI's --device/--platform flags, or the API's " +
		"device=/platform= query parameters)")
	return errors.New(b.String())
}
