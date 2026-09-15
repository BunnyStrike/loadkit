package main

import (
	"testing"

	"github.com/bunnystrike/rigbench/internal/capmap"
)

func TestReviewMapPromotesConfirmedCriticals(t *testing.T) {
	g := capmap.GameCapabilities{Settings: []capmap.Setting{
		{Name: "Frame Generation", Current: "On", Critical: true, Status: capmap.StatusNeedsConfirm},
		{Name: "Upscaling", Current: "FSR3", Critical: true, Status: capmap.StatusConflict, ConfigValue: "Off"},
		{Name: "Texture Quality", Current: "High", Critical: false, Status: capmap.StatusUnverified},
	}}
	decide := func(s capmap.Setting) reviewDecision {
		if s.Name == "Frame Generation" {
			return reviewDecision{Value: "Off", Confirm: true} // correct it
		}
		return reviewDecision{Value: s.Current, Confirm: true} // accept the read
	}
	out := reviewMap(g, "james", "2026-09-15T12:00:00Z", decide)
	if out.Settings[0].Status != capmap.StatusHumanConfirmed || out.Settings[0].Current != "Off" || out.Settings[0].ConfirmedBy != "james" {
		t.Errorf("frame-gen after review = %+v", out.Settings[0])
	}
	if out.Settings[1].Status != capmap.StatusHumanConfirmed {
		t.Errorf("upscaling should be human_confirmed, got %v", out.Settings[1].Status)
	}
	if !out.Trusted() {
		t.Error("all criticals confirmed → Trusted()")
	}
}

func TestReviewMapRejectLeavesUnresolved(t *testing.T) {
	g := capmap.GameCapabilities{Settings: []capmap.Setting{
		{Name: "Resolution", Current: "?", Critical: true, Status: capmap.StatusUnread},
	}}
	out := reviewMap(g, "james", "T", func(s capmap.Setting) reviewDecision { return reviewDecision{Confirm: false} })
	if out.Settings[0].Status == capmap.StatusHumanConfirmed {
		t.Error("a rejected/unconfirmed critical must NOT become human_confirmed")
	}
	if out.Trusted() {
		t.Error("map must not be trusted while a critical is unresolved")
	}
}
