package store

import (
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
)

func manifestWith(res string, warmed, primed bool) bundle.Manifest {
	var m bundle.Manifest
	if res != "" {
		m.Settings = map[string]string{"resolution": res}
	}
	m.CacheWarmed = warmed
	m.Primed = primed
	return m
}

func TestSettingsKeyIsDeterministicAndReadable(t *testing.T) {
	k, err := SettingsKey(manifestWith("3840x2160", true, true))
	if err != nil {
		t.Fatalf("SettingsKey: %v", err)
	}
	want := `{"cache_warmed":true,"primed":true,"settings":{"resolution":"3840x2160"}}`
	if k != want {
		t.Errorf("key = %s, want %s", k, want)
	}
	again, _ := SettingsKey(manifestWith("3840x2160", true, true))
	if again != k {
		t.Error("SettingsKey must be deterministic")
	}
}

// Map iteration order must not leak into the key, or the same run would land
// in different populations on different runs of the same binary.
func TestSettingsKeyOrdersMapKeys(t *testing.T) {
	var a, b bundle.Manifest
	a.Settings = map[string]string{"resolution": "4k", "preset": "high", "upscaling": "fsr"}
	b.Settings = map[string]string{"upscaling": "fsr", "preset": "high", "resolution": "4k"}
	ka, _ := SettingsKey(a)
	kb, _ := SettingsKey(b)
	if ka != kb {
		t.Errorf("key depends on map order:\n a=%s\n b=%s", ka, kb)
	}
}

// The three dimensions that make passes incomparable must each split the key.
func TestSettingsKeySplitsOnEachDimension(t *testing.T) {
	base, _ := SettingsKey(manifestWith("3840x2160", true, true))
	cases := []struct {
		name string
		m    bundle.Manifest
	}{
		{"different resolution", manifestWith("2560x1440", true, true)},
		{"different cache_warmed", manifestWith("3840x2160", false, true)},
		{"different primed", manifestWith("3840x2160", true, false)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			k, _ := SettingsKey(tc.m)
			if k == base {
				t.Errorf("%s must produce a different key, both were %s", tc.name, k)
			}
		})
	}
}

// A nil settings map is a real population ("no settings recorded"), not an
// error - and it must never produce the empty string, which the migration
// uses as its not-yet-backfilled sentinel.
func TestSettingsKeyNilSettingsIsARealKey(t *testing.T) {
	k, err := SettingsKey(manifestWith("", false, false))
	if err != nil {
		t.Fatalf("SettingsKey: %v", err)
	}
	if k == "" {
		t.Fatal("the key must never be empty - the migration uses '' as its sentinel")
	}
	want := `{"cache_warmed":false,"primed":false,"settings":{}}`
	if k != want {
		t.Errorf("key = %s, want %s", k, want)
	}
}

// Values containing the characters a delimiter-joined key would use must not
// be able to forge a different population.
func TestSettingsKeyIsEscapingProof(t *testing.T) {
	var a, b bundle.Manifest
	a.Settings = map[string]string{"preset": `high","resolution":"4k`}
	b.Settings = map[string]string{"preset": "high", "resolution": "4k"}
	ka, _ := SettingsKey(a)
	kb, _ := SettingsKey(b)
	if ka == kb {
		t.Errorf("a crafted setting value forged another population's key: %s", ka)
	}
}

func TestDecodeSettingsKeyRoundTrips(t *testing.T) {
	m := manifestWith("3840x2160", true, false)
	k, _ := SettingsKey(m)
	p, err := DecodeSettingsKey(k)
	if err != nil {
		t.Fatalf("DecodeSettingsKey: %v", err)
	}
	if p.Settings["resolution"] != "3840x2160" || !p.CacheWarmed || p.Primed {
		t.Errorf("round trip lost data: %+v", p)
	}
	if p.SettingsKey != k {
		t.Errorf("SettingsKey field = %q, want %q", p.SettingsKey, k)
	}
}

func TestDecodeSettingsKeyRejectsGarbage(t *testing.T) {
	if _, err := DecodeSettingsKey("not json"); err == nil {
		t.Error("want an error for an undecodable key")
	}
}

func popWith(res string, warmed, primed bool, n int) Population {
	m := manifestWith(res, warmed, primed)
	k, _ := SettingsKey(m)
	p, _ := DecodeSettingsKey(k)
	p.Count = n
	return p
}

func boolp(b bool) *bool { return &b }

func TestFilterMatches(t *testing.T) {
	p := popWith("3840x2160", true, true, 9)
	cases := []struct {
		name string
		f    Filter
		want bool
	}{
		{"empty filter matches everything", Filter{}, true},
		{"matching resolution", Filter{Settings: map[string]string{"resolution": "3840x2160"}}, true},
		{"wrong resolution", Filter{Settings: map[string]string{"resolution": "2560x1440"}}, false},
		{"matching cache_warmed", Filter{CacheWarmed: boolp(true)}, true},
		{"wrong cache_warmed", Filter{CacheWarmed: boolp(false)}, false},
		{"matching primed", Filter{Primed: boolp(true)}, true},
		{"wrong primed", Filter{Primed: boolp(false)}, false},
		{"key the population does not have", Filter{Settings: map[string]string{"preset": "high"}}, false},
		{"all dimensions together", Filter{
			Settings:    map[string]string{"resolution": "3840x2160"},
			CacheWarmed: boolp(true), Primed: boolp(true)}, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.f.Matches(p); got != tc.want {
				t.Errorf("Matches = %v, want %v", got, tc.want)
			}
		})
	}
}

// Subset match: a filter naming fewer keys than the population has still
// matches. This is what makes a partial filter meaningful - and it is why an
// under-specified filter can match two populations and must then refuse
// (SelectRuns, Task 3) rather than pick.
func TestFilterIsASubsetMatch(t *testing.T) {
	var m bundle.Manifest
	m.Settings = map[string]string{"resolution": "3840x2160", "preset": "high"}
	m.CacheWarmed, m.Primed = true, true
	k, _ := SettingsKey(m)
	p, _ := DecodeSettingsKey(k)

	f := Filter{Settings: map[string]string{"resolution": "3840x2160"}}
	if !f.Matches(p) {
		t.Error("a filter naming a subset of the population's settings must match")
	}
}
