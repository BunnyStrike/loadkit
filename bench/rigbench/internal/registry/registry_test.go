package registry

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadMissingFileIsEmptyNotError(t *testing.T) {
	r, err := Load(filepath.Join(t.TempDir(), "nope.json"))
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Devices) != 0 {
		t.Fatalf("want empty registry, got %+v", r)
	}
}

func TestLoadReadsRigLinkEntryPlusCatalogueKeys(t *testing.T) {
	p := filepath.Join(t.TempDir(), "devices.json")
	os.WriteFile(p, []byte(`{"devices":[{"alias":"steammachine","host":"192.0.2.10","user":"deck",
	  "device_id":"dd2893b5b4d4b3b8","platform_id":"b4b7fd2c7514086d","cpu":"AMD Custom CPU 1772",
	  "label":"Valve Steam Machine","class":"console-like","display_out":"HDMI 2.0","msrp_usd":499}]}`), 0o644)
	r, err := Load(p)
	if err != nil {
		t.Fatal(err)
	}
	d := r.ByDeviceID("dd2893b5b4d4b3b8")
	if d == nil {
		t.Fatal("device not found by id")
	}
	if d.Alias != "steammachine" || d.Label == nil || *d.Label != "Valve Steam Machine" || d.Class == nil || *d.Class != "console-like" {
		t.Fatalf("entry = %+v", d)
	}
	if d.MSRPUSD == nil || *d.MSRPUSD != 499 {
		t.Fatalf("msrp = %v", d.MSRPUSD)
	}
	if d.Storage != nil {
		t.Fatal("storage was not in the file; must be nil, not an empty string")
	}
	if r.ByDeviceID("nope") != nil || r.ByAlias("nope") != nil {
		t.Fatal("unknown lookups must be nil")
	}
}
