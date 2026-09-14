package platform

import (
	"os"
	"testing"
)

func TestParseDriverFieldsFromRealVulkaninfo(t *testing.T) {
	b, err := os.ReadFile("../../testdata/sysfs/steam-machine/vulkaninfo-summary.txt")
	if err != nil {
		t.Skip("real vulkaninfo fixture not present")
	}
	name, info := parseDriverFields(string(b))
	if name != "radv" {
		t.Errorf("driverName = %q, want radv", name)
	}
	if info != "Mesa 26.0.0-devel (git-9cc9241790)" {
		t.Errorf("driverInfo = %q, want the fixture's Mesa 26.0.0-devel line", info)
	}
}

func TestParseDriverFieldsTable(t *testing.T) {
	cases := []struct {
		in         string
		name, info string
	}{
		{"driverName = nvidia\ndriverInfo = 550.90.07\n", "nvidia", "550.90.07"},
		{"\tdriverName         = radv\n\tdriverInfo         = Mesa 24.1.0-arch1.1 (LLVM 17.0.6)\n", "radv", "Mesa 24.1.0-arch1.1 (LLVM 17.0.6)"},
		{"no driver lines at all\n", "", ""},
		{"", "", ""},
	}
	for _, c := range cases {
		name, info := parseDriverFields(c.in)
		if name != c.name || info != c.info {
			t.Errorf("parseDriverFields(%q) = (%q,%q), want (%q,%q)", c.in, name, info, c.name, c.info)
		}
	}
}

// TestDriverFieldsDoNotTouchThePlatformID: GPUDriverName/GPUDriverInfo are
// record provenance, not identity. Two Infos differing only in them must hash
// to the same id - otherwise a Mesa point release would orphan every corpus,
// which is exactly what the Driver field's emptiness guard exists to prevent.
func TestDriverFieldsDoNotTouchThePlatformID(t *testing.T) {
	a := goldenInfo()
	b := goldenInfo()
	b.GPUDriverName = "radv"
	b.GPUDriverInfo = "Mesa 99.0"
	if computeID(a) != computeID(b) {
		t.Fatalf("GPU driver fields changed platform_id: %s vs %s", computeID(a), computeID(b))
	}
	if a.Driver != "" || b.Driver != "" {
		t.Fatal("Info.Driver must stay empty - it is hashed")
	}
}
