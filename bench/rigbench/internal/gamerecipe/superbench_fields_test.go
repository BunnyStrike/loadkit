package gamerecipe

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadReadsDirectExecAndBuildFields(t *testing.T) {
	dir := t.TempDir()
	yaml := `id: sb
kind: standalone_benchmark
result_format: superbench
expected_build: "9f3c2a1"
validated_builds: ["1111111", "9f3c2a1"]
platforms:
  linux:
    exec_path: "{home}/superbench/superbench.x86_64"
    install_dir: "{home}/superbench"
    process_name: superbench.x86_64
`
	if err := os.WriteFile(filepath.Join(dir, "sb.yaml"), []byte(yaml), 0o644); err != nil {
		t.Fatal(err)
	}
	recipes, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	g := recipes["sb"]
	if got := g.Platforms["linux"].ExecPath; got != "{home}/superbench/superbench.x86_64" {
		t.Errorf("ExecPath = %q", got)
	}
	if g.ExpectedBuild != "9f3c2a1" {
		t.Errorf("ExpectedBuild = %q", g.ExpectedBuild)
	}
	if !g.BuildValidated("9f3c2a1") || g.BuildValidated("deadbee") || g.BuildValidated("") {
		t.Errorf("BuildValidated wrong for %v", g.ValidatedBuilds)
	}
}
