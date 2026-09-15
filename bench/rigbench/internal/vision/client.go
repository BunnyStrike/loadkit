package vision

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// ErrNoToolCall reports that the model answered without emitting a tool call
// — the function-calling analogue of JSON-mode's "JSON Mode couldn't be met".
// The loop treats it as a stall (retry once simplified, then recover/abort).
var ErrNoToolCall = errors.New("vision: model returned no tool call")

const defaultBaseURL = "https://api.cloudflare.com/client/v4/accounts"

// Tool is a function definition the model may call; Parameters is a
// JSON-Schema object describing its arguments.
type Tool struct {
	Name        string
	Description string
	Parameters  json.RawMessage
}

// RunResult is one model turn's tool call plus its cost. Neurons is the
// response's reported neuron count when present, else its total_tokens (the
// caller converts tokens→neurons per the model's rate).
type RunResult struct {
	ToolName  string
	Arguments json.RawMessage
	Neurons   int
}

// Runner is the seam the reader and orchestration depend on so they can be
// tested without a network. *Client satisfies it.
type Runner interface {
	Run(model string, imagePNG []byte, systemPrompt, userPrompt string, tools []Tool) (*RunResult, error)
}

// Client calls the Cloudflare Workers AI run endpoint.
type Client struct {
	http    *http.Client
	account string
	token   string
	baseURL string
}

// NewClient builds a Client. httpClient nil defaults to a client with a
// 60s request timeout (not http.DefaultClient, which has none) — this is
// the loop's only backstop against a stalled Workers AI call hanging
// RunSubGoal forever, since the loop's step/neuron/recover budgets only
// tick after a call returns and RunSession's wall-clock is only checked
// between sub-goals.
func NewClient(httpClient *http.Client, accountID, apiToken string) *Client {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 60 * time.Second}
	}
	return &Client{http: httpClient, account: accountID, token: apiToken, baseURL: defaultBaseURL}
}

// WithBaseURL overrides the API base (for httptest). Returns c for chaining.
func (c *Client) WithBaseURL(base string) *Client { c.baseURL = strings.TrimRight(base, "/"); return c }

func (c *Client) Run(model string, imagePNG []byte, systemPrompt, userPrompt string, tools []Tool) (*RunResult, error) {
	dataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(imagePNG)
	type fn struct {
		Name        string          `json:"name"`
		Description string          `json:"description"`
		Parameters  json.RawMessage `json:"parameters"`
	}
	type toolWire struct {
		Type     string `json:"type"`
		Function fn     `json:"function"`
	}
	tw := make([]toolWire, 0, len(tools))
	for _, t := range tools {
		tw = append(tw, toolWire{Type: "function", Function: fn{t.Name, t.Description, t.Parameters}})
	}
	body := map[string]any{
		"messages": []any{
			map[string]any{"role": "system", "content": systemPrompt},
			map[string]any{"role": "user", "content": []any{
				map[string]any{"type": "text", "text": userPrompt},
				map[string]any{"type": "image_url", "image_url": map[string]any{"url": dataURL}},
			}},
		},
		"tools":       tw,
		"tool_choice": "required",
	}
	buf, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	url := fmt.Sprintf("%s/%s/ai/run/%s", c.baseURL, c.account, model)
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(buf))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode/100 != 2 {
		return nil, fmt.Errorf("vision: workers-ai %s: HTTP %d: %s", model, resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var out struct {
		Success bool `json:"success"`
		Result  struct {
			ToolCalls []struct {
				Name      string          `json:"name"`
				Arguments json.RawMessage `json:"arguments"`
			} `json:"tool_calls"`
			Usage struct {
				Neurons     int `json:"neurons"`
				TotalTokens int `json:"total_tokens"`
			} `json:"usage"`
		} `json:"result"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("vision: decode response: %w", err)
	}
	if len(out.Result.ToolCalls) == 0 {
		return nil, ErrNoToolCall
	}
	neurons := out.Result.Usage.Neurons
	if neurons == 0 {
		neurons = out.Result.Usage.TotalTokens
	}
	tc := out.Result.ToolCalls[0]
	return &RunResult{ToolName: tc.Name, Arguments: tc.Arguments, Neurons: neurons}, nil
}
