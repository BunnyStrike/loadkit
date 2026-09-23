package suite

import (
	"reflect"
	"testing"
)

func TestSuperbenchSuites(t *testing.T) {
	cases := map[string]map[string]map[string]string{
		"../../suites/superbench-steam-machine.yaml": {
			"sm-1440-high":   {"resolution": "2560x1440", "preset": "high"},
			"sm-4k-high":     {"resolution": "3840x2160", "preset": "high"},
			"sm-1080-medium": {"resolution": "1920x1080", "preset": "medium"},
		},
		"../../suites/superbench-deck.yaml": {
			"deck-800-low":    {"resolution": "1280x800", "preset": "low"},
			"deck-800-medium": {"resolution": "1280x800", "preset": "medium"},
		},
	}
	for path, want := range cases {
		s, err := Load(path)
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		if len(s.Titles) != 1 || s.Titles[0].ID != "superbench" || s.Passes != 3 {
			t.Fatalf("%s: titles/passes = %+v / %d", path, s.Titles, s.Passes)
		}
		if !reflect.DeepEqual(s.Titles[0].Presets, want) {
			t.Errorf("%s: presets = %v, want %v", path, s.Titles[0].Presets, want)
		}
	}
}
