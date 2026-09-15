package capmap

import (
	"testing"

	"github.com/bunnystrike/rigbench/internal/vision"
)

func TestVerifyStatuses(t *testing.T) {
	reads := []vision.SettingRead{
		{Name: "Frame Generation", Value: "On", Confidence: 0.8},   // config disagrees -> conflict
		{Name: "Resolution", Value: "3840x2160", Confidence: 0.9},  // config agrees -> confirmed
		{Name: "Motion Blur", Value: "Off", Confidence: 0.7},       // no config key -> unverified
		{Name: "Shadow Quality", Value: "", Confidence: 0.2},       // empty read -> unread
	}
	config := map[string]string{
		"FrameGeneration": "Off",
		"Resolution":      "3840x2160",
	}
	fieldMap := map[string]string{
		"Frame Generation": "FrameGeneration",
		"Resolution":       "Resolution",
	}
	got := Verify(reads, config, fieldMap)
	if got[0].Status != StatusConflict || got[0].ConfigValue != "Off" {
		t.Errorf("frame-gen: got %+v, want conflict/Off", got[0])
	}
	if !got[0].Critical {
		t.Error("frame generation must be critical")
	}
	if got[1].Status != StatusConfirmed {
		t.Errorf("resolution: got %v, want confirmed", got[1].Status)
	}
	if got[2].Status != StatusUnverified {
		t.Errorf("motion blur: got %v, want unverified", got[2].Status)
	}
	if got[3].Status != StatusUnread {
		t.Errorf("shadow (empty read): got %v, want unread", got[3].Status)
	}
}

func TestVerifyMatchIsCaseAndSpaceInsensitive(t *testing.T) {
	got := Verify(
		[]vision.SettingRead{{Name: "Upscaling", Value: " fsr 3 quality ", Confidence: 0.9}},
		map[string]string{"Upscaling": "FSR 3 Quality"},
		map[string]string{"Upscaling": "Upscaling"},
	)
	if got[0].Status != StatusConfirmed {
		t.Errorf("normalized match should confirm, got %v", got[0].Status)
	}
}
