package gamerecipe

import (
	"reflect"
	"testing"
)

func TestShippedSuperbenchRecipe(t *testing.T) {
	recipes, err := Load("../../recipes/games")
	if err != nil {
		t.Fatal(err)
	}
	g, ok := recipes["superbench"]
	if !ok {
		t.Fatal("recipes/games/superbench.yaml not loaded")
	}
	if !g.IsStandalone() || g.ResultFormat != "superbench" || g.AppID != "" {
		t.Errorf("kind/format/appid = %v/%q/%q", g.IsStandalone(), g.ResultFormat, g.AppID)
	}
	// Godot 4 consumes a bare --benchmark as its own engine flag; only args
	// after the "--" separator reach OS.get_cmdline_user_args (CONTRACT.md "Input").
	if !reflect.DeepEqual(g.LaunchArgs, []string{"--", "--benchmark"}) {
		t.Errorf("launch_args = %v", g.LaunchArgs)
	}
	if !reflect.DeepEqual(g.SettingsMap, map[string]string{"resolution": "resolution", "preset": "preset"}) {
		t.Errorf("settings_map = %v", g.SettingsMap)
	}
	p := g.Platforms["linux"]
	if p.ExecPath != "{home}/superbench/superbench.x86_64" || p.InstallDir != "{home}/superbench" ||
		p.TriggerFile != "superbench.cfg" || p.TemplateFile != "superbench.cfg.template" ||
		p.ResultGlob != "superbench_*.csv" || p.ProcessName != "superbench.x86_64" || p.RunMode != "native" {
		t.Errorf("linux platform = %+v", p)
	}
	if len(g.ValidatedBuilds) != 1 || len(g.ValidatedBuilds[0]) != 7 || g.ExpectedBuild != g.ValidatedBuilds[0] {
		t.Errorf("validated_builds = %v, expected_build = %q; want exactly the one hardware-validated build (superbench/VALIDATION.md)", g.ValidatedBuilds, g.ExpectedBuild)
	}
}
