package vision

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRunSendsImageAndToolsReturnsToolCall(t *testing.T) {
	var gotAuth, gotBody, gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.URL.Path
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(200)
		_, _ = w.Write([]byte(`{"success":true,"result":{"tool_calls":[{"name":"classify_screen","arguments":{"class":"settings","confidence":0.91}}],"usage":{"total_tokens":1234}}}`))
	}))
	defer srv.Close()

	c := NewClient(srv.Client(), "acct123", "cf_token").WithBaseURL(srv.URL)
	tools := []Tool{{Name: "classify_screen", Description: "classify", Parameters: json.RawMessage(`{"type":"object"}`)}}
	res, err := c.Run("@cf/google/gemma-4-26b-a4b-it", []byte("PNGDATA"), "sys", "user", tools)
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if gotAuth != "Bearer cf_token" {
		t.Errorf("Authorization = %q, want Bearer cf_token", gotAuth)
	}
	if !strings.Contains(gotBody, "data:image/png;base64,") {
		t.Error("request body must carry the image as a base64 data URL")
	}
	if !strings.Contains(gotPath, "/acct123/ai/run/@cf/google/gemma-4-26b-a4b-it") {
		t.Errorf("request path = %q, want it to carry the account id and model", gotPath)
	}
	if res.ToolName != "classify_screen" {
		t.Errorf("ToolName = %q, want classify_screen", res.ToolName)
	}
	if res.Neurons != 1234 {
		t.Errorf("Neurons = %d, want 1234 (fallback to total_tokens)", res.Neurons)
	}
	var args struct {
		Class      string  `json:"class"`
		Confidence float64 `json:"confidence"`
	}
	if err := json.Unmarshal(res.Arguments, &args); err != nil {
		t.Fatalf("arguments: %v", err)
	}
	if args.Class != "settings" || args.Confidence != 0.91 {
		t.Errorf("args = %+v, want settings/0.91", args)
	}
}

func TestRunNoToolCallIsError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"success":true,"result":{"tool_calls":[],"usage":{"total_tokens":10}}}`))
	}))
	defer srv.Close()
	c := NewClient(srv.Client(), "a", "t").WithBaseURL(srv.URL)
	_, err := c.Run("m", []byte("x"), "s", "u", []Tool{{Name: "n", Parameters: json.RawMessage(`{}`)}})
	if !errors.Is(err, ErrNoToolCall) {
		t.Fatalf("want ErrNoToolCall, got %v", err)
	}
}

func TestRunNon2xxIsError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(401)
		_, _ = w.Write([]byte(`{"success":false,"errors":[{"message":"bad token"}]}`))
	}))
	defer srv.Close()
	c := NewClient(srv.Client(), "a", "t").WithBaseURL(srv.URL)
	if _, err := c.Run("m", []byte("x"), "s", "u", nil); err == nil {
		t.Fatal("want error on 401, got nil")
	}
}

func TestRunNeuronsFromUsageWhenPresent(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(200)
		_, _ = w.Write([]byte(`{"success":true,"result":{"tool_calls":[{"name":"classify_screen","arguments":{"class":"settings"}}],"usage":{"neurons":4200,"total_tokens":1234}}}`))
	}))
	defer srv.Close()

	c := NewClient(srv.Client(), "acct123", "cf_token").WithBaseURL(srv.URL)
	tools := []Tool{{Name: "classify_screen", Description: "classify", Parameters: json.RawMessage(`{"type":"object"}`)}}
	res, err := c.Run("@cf/google/gemma-4-26b-a4b-it", []byte("PNGDATA"), "sys", "user", tools)
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Neurons != 4200 {
		t.Errorf("Neurons = %d, want 4200 (reported neuron count)", res.Neurons)
	}
}
