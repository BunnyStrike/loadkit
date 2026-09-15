package couchrig

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNormalizeResolution(t *testing.T) {
	cases := []struct {
		in   string
		want string
		ok   bool
	}{
		{"2560x1440", "1440p", true},
		{"1920x1080", "1080p", true},
		{"3840x2160", "4k", true},
		{"1440p", "1440p", true},     // already a tier
		{"4K", "4k", true},           // case-insensitive
		{"3440x1440", "1440p", true}, // ultrawide collapses by height
		{"1280x720", "", false},      // 720p has no couchrig tier - refuse, don't round up
		{"garbage", "", false},       // unparseable - refuse
		{"", "", false},              // empty - refuse
	}
	for _, c := range cases {
		got, ok := NormalizeResolution(c.in)
		if got != c.want || ok != c.ok {
			t.Errorf("NormalizeResolution(%q) = (%q,%v), want (%q,%v)", c.in, got, ok, c.want, c.ok)
		}
	}
}

func TestNormalizeOS(t *testing.T) {
	cases := []struct {
		in   string
		want string
		ok   bool
	}{
		{"SteamOS", "steamos", true},
		{"steamos", "steamos", true},
		{"Bazzite", "bazzite", true},
		{"Bazzite (NVIDIA)", "bazzite-nvidia", true},
		{"Windows 11", "windows", true},
		{"Ubuntu", "", false}, // couchrig has no value - attribute nothing, not a wrong one
		{"", "", false},
	}
	for _, c := range cases {
		got, ok := NormalizeOS(c.in)
		if got != c.want || ok != c.ok {
			t.Errorf("NormalizeOS(%q) = (%q,%v), want (%q,%v)", c.in, got, ok, c.want, c.ok)
		}
	}
}

func TestNormalizeUpscaling(t *testing.T) {
	cases := []struct {
		name          string
		settings      map[string]string
		wantValue     string
		wantConfident bool
		wantPresent   bool
	}{
		{"native off", map[string]string{"upscaler": "none"}, "none", true, true},
		{"no upscaler key", map[string]string{}, "", false, false},
		{"fsr quality named", map[string]string{"upscaler": "fsr2", "upscaler_quality": "quality"}, "fsr-quality", true, true},
		{"fsr balanced named", map[string]string{"upscaler": "fsr", "upscaler_quality": "Balanced"}, "fsr-balanced", true, true},
		// The real Cyberpunk capture: fsr2 quality "0" (= Auto/dynamic). couchrig
		// has no Auto tier, so this is UNCONFIDENT - must not be guessed into a tier.
		{"fsr numeric index (ambiguous)", map[string]string{"upscaler": "fsr2", "upscaler_quality": "0"}, "", false, true},
		{"dlss (no couchrig tier)", map[string]string{"upscaler": "dlss", "upscaler_quality": "quality"}, "", false, true},
		{"already a couchrig value", map[string]string{"upscaling": "fsr-performance"}, "fsr-performance", true, true},
	}
	for _, c := range cases {
		v, conf, pres := NormalizeUpscaling(c.settings)
		if v != c.wantValue || conf != c.wantConfident || pres != c.wantPresent {
			t.Errorf("%s: NormalizeUpscaling = (%q,%v,%v), want (%q,%v,%v)", c.name, v, conf, pres, c.wantValue, c.wantConfident, c.wantPresent)
		}
	}
}

func TestPostSendsBearerAndReturnsResponse(t *testing.T) {
	var gotAuth, gotBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		w.WriteHeader(201)
		_, _ = w.Write([]byte(`{"ok":true,"written":1,"skipped":[],"bundleUrl":"/x"}`))
	}))
	defer srv.Close()

	rig := 123.4
	p := Payload{
		Profile:   Profile{Aggregates: map[string]Aggregate{"w": {FPSAvg: 60, Valid: true}}, RigIndex: &rig},
		Platform:  Platform{OS: "steamos", Session: "gamescope"},
		Manifests: []Manifest{{RunID: "r1", Workload: "w", BundleHash: "h1", Settings: Settings{Resolution: "1440p", Preset: "high", Upscaling: "none"}}},
	}
	resp, err := Post(srv.Client(), srv.URL, "rbk_secret", p, nil)
	if err != nil {
		t.Fatalf("Post: %v", err)
	}
	if gotAuth != "Bearer rbk_secret" {
		t.Errorf("auth header = %q", gotAuth)
	}
	if resp.Written != 1 || resp.Status != 201 {
		t.Errorf("resp = %+v", resp)
	}
	// rig_index present because a baseline produced it
	var decoded map[string]any
	_ = json.Unmarshal([]byte(gotBody), &decoded)
	if _, ok := decoded["profile"].(map[string]any)["rig_index"]; !ok {
		t.Errorf("expected rig_index in body, got %s", gotBody)
	}
}

func TestPostNon2xxIsError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(401)
		_, _ = w.Write([]byte(`{"ok":false,"error":"unauthorized"}`))
	}))
	defer srv.Close()
	if _, err := Post(srv.Client(), srv.URL, "bad", Payload{}, nil); err == nil {
		t.Fatal("expected error on 401, got nil")
	}
}

func TestRigIndexOmittedWhenNil(t *testing.T) {
	p := Payload{Profile: Profile{Aggregates: map[string]Aggregate{"w": {FPSAvg: 60}}}}
	b, _ := json.Marshal(p)
	var decoded map[string]any
	_ = json.Unmarshal(b, &decoded)
	if _, ok := decoded["profile"].(map[string]any)["rig_index"]; ok {
		t.Errorf("rig_index must be absent when nil, got %s", b)
	}
}

// The native sentinel exists so a native Linux port can state its runtime instead of
// leaving the field empty. Empty is "not recorded" and lands a row pending forever -
// which is what stranded the first Shadow of the Tomb Raider row.
func TestNormalizeProtonNativeSentinel(t *testing.T) {
	for _, in := range []string{"native", "Native", "  NATIVE  "} {
		got, ok := NormalizeProton(in)
		if !ok || got != NativeProton {
			t.Errorf("NormalizeProton(%q) = (%q, %v), want (%q, true)", in, got, ok, NativeProton)
		}
		if !IsNativeProton(in) {
			t.Errorf("IsNativeProton(%q) = false, want true", in)
		}
	}
}

func TestNormalizeProtonEmptyStaysEmpty(t *testing.T) {
	got, ok := NormalizeProton("   ")
	if !ok || got != "" {
		t.Errorf(`NormalizeProton("   ") = (%q, %v), want ("", true) - empty means "not recorded"`, got, ok)
	}
	if IsNativeProton("") {
		t.Error("an EMPTY protonVersion must not read as a native run - that conflation is the bug")
	}
}

func TestNormalizeProtonPassesRealVersionsThrough(t *testing.T) {
	// rigbench does not own couchrig's version vocabulary; it must not rewrite one.
	for _, in := range []string{"GE-Proton9-27", "10.0-2e", "Proton Experimental", "11.0-100"} {
		got, ok := NormalizeProton(" " + in + " ")
		if !ok || got != in {
			t.Errorf("NormalizeProton(%q) = (%q, %v), want (%q, true)", in, got, ok, in)
		}
		if IsNativeProton(in) {
			t.Errorf("IsNativeProton(%q) = true, want false", in)
		}
	}
}

// These LOOK filled in. couchrig's gate only checks non-empty, so shipping one would
// approve a row whose runtime no reader can check - strictly worse than empty.
func TestNormalizeProtonRefusesPlaceholders(t *testing.T) {
	for _, in := range []string{"none", "None", "N/A", "na", "null", "nil", "unknown", "TBD", "-", "--", "?", "latest"} {
		if got, ok := NormalizeProton(in); ok {
			t.Errorf("NormalizeProton(%q) = (%q, true), want refused - it states nothing about the run", in, got)
		}
	}
}

// TestPlatformCarriesOSBuildAndBranch pins that the update track and OS build
// reach couchrig. Without the track, a number captured on a SteamOS BETA image
// is indistinguishable from one captured on stable - different Mesa, different
// kernel patches - and a reader comparing the two has no way to know.
func TestPlatformCarriesOSBuildAndBranch(t *testing.T) {
	b, err := json.Marshal(Platform{
		OS: "steamos", SteamOSVersion: "3.8.25",
		SteamOSBuildID: "20260807.2", SteamOSBranch: "beta",
	})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	for _, want := range []string{`"steamos_build_id":"20260807.2"`, `"steamos_branch":"beta"`} {
		if !strings.Contains(string(b), want) {
			t.Errorf("payload %s does not contain %s", b, want)
		}
	}
}

// TestPlatformOmitsUnknownBuildAndBranch: on a host where these are unknown the
// keys must be ABSENT, not present-and-empty. couchrig treats an empty
// provenance field as "not recorded" and lands the row PENDING, which is
// honest; a key that is present but blank invites the reader to treat unknown
// as answered.
func TestPlatformOmitsUnknownBuildAndBranch(t *testing.T) {
	b, _ := json.Marshal(Platform{OS: "steamos"})
	for _, absent := range []string{"steamos_build_id", "steamos_branch"} {
		if strings.Contains(string(b), absent) {
			t.Errorf("payload %s should omit %q entirely when unknown", b, absent)
		}
	}
}

func TestPostSignsBodyWhenKeyProvided(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	var gotSig, gotBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotSig = r.Header.Get("X-Rigbench-Signature")
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	if _, err := Post(srv.Client(), srv.URL, "rbk_secret", Payload{}, priv); err != nil {
		t.Fatal(err)
	}
	if gotSig == "" {
		t.Fatal("expected X-Rigbench-Signature header")
	}
	sig, err := base64.StdEncoding.DecodeString(gotSig)
	if err != nil {
		t.Fatal(err)
	}
	if !ed25519.Verify(pub, []byte(gotBody), sig) {
		t.Fatal("signature does not verify over the exact request body")
	}
}

func TestPostOmitsSignatureWhenNoKey(t *testing.T) {
	var gotSig string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotSig = r.Header.Get("X-Rigbench-Signature")
		w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	if _, err := Post(srv.Client(), srv.URL, "rbk_secret", Payload{}, nil); err != nil {
		t.Fatal(err)
	}
	if gotSig != "" {
		t.Fatalf("expected no signature header, got %q", gotSig)
	}
}
