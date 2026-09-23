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
	if !reflect.DeepEqual(g.LaunchArgs, []string{"--benchmark"}) {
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
	if len(g.ValidatedBuilds) != 0 {
		t.Errorf("validated_builds = %v; builds are added only after hardware validation (spec §8.4)", g.ValidatedBuilds)
	}
}
