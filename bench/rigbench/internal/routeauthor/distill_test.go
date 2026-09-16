package routeauthor

import (
	"testing"

	"github.com/bunnystrike/rigbench/internal/navloop"
)

func TestDistillBuildsMinimalRoute(t *testing.T) {
	tr := navloop.Transcript{
		Game: "demo",
		Turns: []navloop.Turn{
			{SubGoal: "G1", Action: "btn:a", Note: "dismiss popup"},
			{SubGoal: "G1", Action: "btn:b", Note: "recover"},       // noise -> dropped
			{SubGoal: "G1", Action: "", Note: "planner error"},      // no token -> dropped
			{SubGoal: "G3", Action: "wait:2500", Note: "load save"},
			{SubGoal: "G3", Action: "give_up"},                      // give_up -> dropped
			{SubGoal: "G4", Action: "axis:rx:0.5:400"},              // G4 turn -> not from transcript (comes via reach)
		},
	}
	rt := Distill(tr, []string{"axis:rx:0.5:400", "axis:ry:0.2:300"}, "demo-scene", 60)
	if rt.Name != "demo-fixed" {
		t.Errorf("Name = %q, want demo-fixed", rt.Name)
	}
	got := []string{}
	for _, s := range rt.Steps {
		got = append(got, s.Token)
	}
	want := []string{"btn:a", "wait:2500", "axis:rx:0.5:400", "axis:ry:0.2:300", "expect:demo-scene", "capture:60"}
	if len(got) != len(want) {
		t.Fatalf("steps = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("steps = %v, want %v", got, want)
		}
	}
	// The expect step carries recovery.
	for _, s := range rt.Steps {
		if s.Token == "expect:demo-scene" {
			if s.Retries != 3 || len(s.OnFail) != 1 || s.OnFail[0] != "wait:5000" {
				t.Errorf("expect step recovery = %+v", s)
			}
		}
	}
}
