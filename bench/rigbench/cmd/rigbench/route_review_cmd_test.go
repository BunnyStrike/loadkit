package main

import "testing"

func TestConfirmFromLine(t *testing.T) {
	cases := []struct {
		line      string
		confirmed bool
		note      string
	}{
		{"y", true, ""},
		{"yes", true, ""},
		{"Y looks good", true, "looks good"},
		{"yes GPU pegged at 99%", true, "GPU pegged at 99%"},
		{"n", false, "n"},
		{"no", false, "no"},
		{"", false, ""},
		{"not sure", false, "not sure"},
	}
	for _, c := range cases {
		got, note := confirmFromLine(c.line)
		if got != c.confirmed {
			t.Errorf("confirmFromLine(%q) confirmed=%v, want %v", c.line, got, c.confirmed)
		}
		if c.confirmed && note != c.note {
			t.Errorf("confirmFromLine(%q) note=%q, want %q", c.line, note, c.note)
		}
	}
}
