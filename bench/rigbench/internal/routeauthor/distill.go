package routeauthor

import (
	"fmt"
	"strings"

	"github.com/bunnystrike/rigbench/internal/navloop"
	"github.com/bunnystrike/rigbench/internal/route"
)

var noiseMarkers = []string{"recover", "stall", "bad action", "unexpected", "budget", "target reached", "send error"}

// isNoiseNote reports whether a turn's note marks it as a non-progress turn
// (stall/recover/bad-action/budget/reached) that must not become a route step.
func isNoiseNote(note string) bool {
	n := strings.ToLower(note)
	for _, m := range noiseMarkers {
		if strings.Contains(n, m) {
			return true
		}
	}
	return false
}

// Distill produces the minimal deterministic fixed-route from a nav session:
// the G1→G3 input tokens that advanced, then the accepted candidate's reach
// path (the G4 camera moves to the vantage), then the determinism checkpoint,
// then the single measured capture window. Correctness is proven by the
// re-run (Calibrate); a route that does not re-reach its scene is handed off
// reproducibility: unproven.
func Distill(tr navloop.Transcript, reach []string, checkpointName string, captureSecs int) route.Route {
	steps := []route.Step{}
	for _, t := range tr.Turns {
		if t.SubGoal != "G1" && t.SubGoal != "G3" {
			continue
		}
		if t.Action == "" || t.Action == "give_up" || isNoiseNote(t.Note) {
			continue
		}
		steps = append(steps, route.Step{Token: t.Action})
	}
	for _, tok := range reach {
		steps = append(steps, route.Step{Token: tok})
	}
	steps = append(steps, route.Step{Token: "expect:" + checkpointName, OnFail: []string{"wait:5000"}, Retries: 3})
	steps = append(steps, route.Step{Token: fmt.Sprintf("capture:%d", captureSecs)})
	return route.Route{Name: tr.Game + "-fixed", Steps: steps}
}
