package vision

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestScoreReads(t *testing.T) {
	expected := []ExpectedRead{
		{Name: "Frame Generation", Value: "On"},
		{Name: "Upscaling", Value: "FSR 3 Quality"},
		{Name: "Resolution", Value: "3840x2160"},
	}
	got := []SettingRead{
		{Name: "frame generation", Value: "on"},         // name+value hit (normalized)
		{Name: "Upscaling", Value: "FSR 3 Balanced"},     // name hit, value miss
		// Resolution missing entirely                    // name miss
	}
	r := ScoreReads(expected, got)
	if r.Total != 3 || r.NameHits != 2 || r.ValueHits != 1 {
		t.Fatalf("got %+v, want Total3 NameHits2 ValueHits1", r)
	}
	if r.NameAccuracy() < 0.66 || r.NameAccuracy() > 0.67 {
		t.Errorf("NameAccuracy = %v, want ~0.667", r.NameAccuracy())
	}
}

func TestReaderEvalLive(t *testing.T) {
	if os.Getenv("RIGBENCH_VISION_EVAL") != "1" {
		t.Skip("set RIGBENCH_VISION_EVAL=1 (and CLOUDFLARE_* creds) to run the live reader eval")
	}
	acct, tok := os.Getenv("CLOUDFLARE_ACCOUNT_ID"), os.Getenv("CLOUDFLARE_API_TOKEN")
	if acct == "" || tok == "" {
		t.Fatal("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN required for the live eval")
	}
	model := os.Getenv("RIGBENCH_READ_MODEL")
	if model == "" {
		model = "@cf/google/gemma-4-26b-a4b-it"
	}
	r := &Reader{R: NewClient(nil, acct, tok), ReadModel: model, ClassifyModel: model}
	shots, _ := filepath.Glob("testdata/eval/*.png")
	if len(shots) == 0 {
		t.Skip("no eval fixtures present under testdata/eval/")
	}
	for _, shot := range shots {
		shot := shot
		t.Run(filepath.Base(shot), func(t *testing.T) {
			img, err := os.ReadFile(shot)
			if err != nil {
				t.Fatal(err)
			}
			expRaw, err := os.ReadFile(shot[:len(shot)-len(".png")] + ".expected.json")
			if err != nil {
				t.Fatalf("missing expected file: %v", err)
			}
			var expected []ExpectedRead
			if err := json.Unmarshal(expRaw, &expected); err != nil {
				t.Fatal(err)
			}
			got, _, err := r.ReadSettings(img)
			if err != nil {
				t.Fatalf("ReadSettings: %v", err)
			}
			res := ScoreReads(expected, got)
			t.Logf("%s: name=%.2f value=%.2f (%d expected)", filepath.Base(shot), res.NameAccuracy(), res.ValueAccuracy(), res.Total)
			if res.NameAccuracy() < 0.95 {
				t.Errorf("name accuracy %.2f < 0.95", res.NameAccuracy())
			}
		})
	}
}
