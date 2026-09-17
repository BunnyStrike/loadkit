package main

import (
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/routereview"
)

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

// TestRejectionMessageListsUnconfirmedItems covers the ordinary rejection
// path: one or more checklist items were not confirmed, so they must be
// named.
func TestRejectionMessageListsUnconfirmedItems(t *testing.T) {
	items := []routereview.CheckItem{
		{Key: "gpu_bound", Confirmed: true},
		{Key: "checkpoint_unique", Confirmed: false},
		{Key: "no_rng", Confirmed: false},
	}
	msg := rejectionMessage(items)
	if !strings.Contains(msg, "unconfirmed items:") {
		t.Errorf("message should list unconfirmed items, got %q", msg)
	}
	if !strings.Contains(msg, "- checkpoint_unique") || !strings.Contains(msg, "- no_rng") {
		t.Errorf("message missing unconfirmed item keys, got %q", msg)
	}
	if strings.Contains(msg, "- gpu_bound") {
		t.Errorf("message should not list the confirmed item, got %q", msg)
	}
}

// TestRejectionMessageOnDeclinedPromote covers the confusing case the fix
// targets: every checklist item was confirmed, so a declined/aborted final
// promote prompt must not print an empty "unconfirmed items:" list.
func TestRejectionMessageOnDeclinedPromote(t *testing.T) {
	items := []routereview.CheckItem{
		{Key: "gpu_bound", Confirmed: true},
		{Key: "checkpoint_unique", Confirmed: true},
		{Key: "no_rng", Confirmed: true},
		{Key: "settings_match", Confirmed: true},
		{Key: "save_choice_safe", Confirmed: true},
	}
	msg := rejectionMessage(items)
	if strings.Contains(msg, "unconfirmed items:") {
		t.Errorf("message should not claim unconfirmed items when all were confirmed, got %q", msg)
	}
	if !strings.Contains(msg, "promotion declined") || !strings.Contains(msg, "status: rejected") {
		t.Errorf("message should clearly explain the declined-promote rejection, got %q", msg)
	}
}
