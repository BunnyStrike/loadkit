package sensors

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

type wall struct {
	url    string
	client *http.Client
}

// NewWall reads true system power from a smart plug's local HTTP API. The
// response shape below is Shelly's ("apower" in watts, e.g. a Shelly Plus
// Plug S) - adjust the field for a different meter and record which meter
// was used in the findings log.
//
// The 2s client timeout is not incidental: Read is called synchronously by
// Sampler's tick loop (sensors.go), so a wall meter that's unplugged,
// rebooting, or just slow to answer must still return promptly - an
// unbounded HTTP call here would stall every other Source sharing that
// Sampler, not just this one. Timing out still counts as this tick failing
// (Read returns an error, Sampler.Start's merge loop skips it), which is the
// correct outcome for a genuinely unreachable meter - it must not silently
// resolve to 0 W.
func NewWall(url string) Source {
	return wall{url: url, client: &http.Client{Timeout: 2 * time.Second}}
}

func (wall) Name() string { return "wall" }

func (w wall) Read() (Sample, error) {
	resp, err := w.client.Get(w.url)
	if err != nil {
		return Sample{}, fmt.Errorf("sensors: wall meter request: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return Sample{}, fmt.Errorf("sensors: wall meter returned %s", resp.Status)
	}
	var body struct {
		APower float64 `json:"apower"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return Sample{}, fmt.Errorf("sensors: decode wall meter response: %w", err)
	}
	var s Sample
	s.set(ChanWallPower, body.APower)
	return s, nil
}
