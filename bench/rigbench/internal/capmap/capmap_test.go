package capmap

import (
	"path/filepath"
	"testing"
)

func TestIsCriticalMatchesHonestySet(t *testing.T) {
	crit := []string{"Frame Generation", "frame gen", "Upscaling", "DLSS", "FSR 3", "Render Resolution", "Resolution", "V-Sync", "Frame Rate Limit"}
	for _, n := range crit {
		if !IsCritical(n) {
			t.Errorf("IsCritical(%q) = false, want true", n)
		}
	}
	cosmetic := []string{"Texture Quality", "Shadow Quality", "View Distance", "Anti-Aliasing"}
	for _, n := range cosmetic {
		if IsCritical(n) {
			t.Errorf("IsCritical(%q) = true, want false", n)
		}
	}
}

func TestIsCriticalResolutionWholeWordMatch(t *testing.T) {
	// "resolution" as a whole word should match
	wholeCrit := []string{"Resolution", "Render Resolution", "FullScreen Resolution 30bpp", "Resolution Scale"}
	for _, n := range wholeCrit {
		if !IsCritical(n) {
			t.Errorf("IsCritical(%q) = false, want true (should match 'resolution' as whole word)", n)
		}
	}
	// "resolution" only as a substring in a longer word should NOT match
	notCrit := []string{"Resolutionary Mode"}
	for _, n := range notCrit {
		if IsCritical(n) {
			t.Errorf("IsCritical(%q) = true, want false ('resolution' is only a substring, not a whole word)", n)
		}
	}
}

func TestTrustedRequiresCriticalConfirmed(t *testing.T) {
	g := GameCapabilities{Settings: []Setting{
		{Name: "Texture Quality", Critical: false, Status: StatusUnverified},
		{Name: "Frame Generation", Critical: true, Status: StatusConfirmed},
		{Name: "Upscaling", Critical: true, Status: StatusHumanConfirmed},
	}}
	if !g.Trusted() {
		t.Fatal("all critical confirmed/human_confirmed → Trusted() must be true")
	}
	g.Settings[1].Status = StatusConflict
	if g.Trusted() {
		t.Fatal("a critical conflict → Trusted() must be false")
	}
	if got := g.CriticalUnresolved(); len(got) != 1 || got[0] != 1 {
		t.Errorf("CriticalUnresolved = %v, want [1]", got)
	}
}

func TestSaveLoadRoundTrip(t *testing.T) {
	p := filepath.Join(t.TempDir(), "map.yaml")
	g := GameCapabilities{AppID: "123", BuildID: "b1", Model: "gemma", CapturedAt: "2026-09-15",
		Settings: []Setting{{Name: "Resolution", Current: "3840x2160", Critical: true, Status: StatusConfirmed, Confidence: 0.9}}}
	if err := g.Save(p); err != nil {
		t.Fatalf("Save: %v", err)
	}
	got, err := Load(p)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if got.AppID != "123" || len(got.Settings) != 1 || got.Settings[0].Current != "3840x2160" {
		t.Errorf("round-trip mismatch: %+v", got)
	}
}
