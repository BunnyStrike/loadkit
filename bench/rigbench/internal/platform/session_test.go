package platform

import "testing"

func TestSessionSatisfies(t *testing.T) {
	cases := []struct {
		live, required string
		want           SessionVerdict
	}{
		{"gamescope", "", SessionOK},
		{"gamescope", "any", SessionOK},
		{"gamescope", "game", SessionOK},
		{"gamescope", "desktop", SessionMismatch},
		{"desktop", "desktop", SessionOK},
		{"wayland", "desktop", SessionOK},
		{"x11", "desktop", SessionOK},
		{"desktop", "game", SessionMismatch},
		{"unknown", "game", SessionUnverifiable},
		{"unknown", "desktop", SessionUnverifiable},
		{"unknown", "any", SessionOK},
	}
	for _, c := range cases {
		got, reason := SessionSatisfies(c.live, c.required)
		if got != c.want {
			t.Errorf("SessionSatisfies(%q,%q) = %v; want %v", c.live, c.required, got, c.want)
		}
		if got != SessionOK && reason == "" {
			t.Errorf("SessionSatisfies(%q,%q) gave empty reason for non-OK verdict", c.live, c.required)
		}
	}
}
