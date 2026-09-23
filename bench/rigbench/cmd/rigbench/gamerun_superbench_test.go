package main

import (
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
)

func TestExpectedBuildWarning(t *testing.T) {
	raw := []byte(`# superbench-meta: {"schema_version":1,"build_id":"abc1234"}` + "\nframe,t_ms,frametime_ms,gpu_ms,zone\n")
	sb := gamerecipe.GameRecipe{ID: "superbench", ResultFormat: "superbench", ExpectedBuild: "9f3c2a1"}
	if w := expectedBuildWarning(sb, raw); !strings.Contains(w, "9f3c2a1") || !strings.Contains(w, "abc1234") {
		t.Errorf("mismatch warning = %q, want both builds named", w)
	}
	sb.ExpectedBuild = "abc1234"
	if w := expectedBuildWarning(sb, raw); w != "" {
		t.Errorf("matching build warned: %q", w)
	}
	sb.ExpectedBuild = ""
	if w := expectedBuildWarning(sb, raw); w != "" {
		t.Errorf("no expected_build declared, yet warned: %q", w)
	}
	other := gamerecipe.GameRecipe{ID: "alien-isolation", ResultFormat: "alien-isolation", ExpectedBuild: "x"}
	if w := expectedBuildWarning(other, raw); w != "" {
		t.Errorf("a format that does not self-report a build warned: %q", w)
	}
}
