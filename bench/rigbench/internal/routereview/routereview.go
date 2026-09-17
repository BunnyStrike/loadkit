package routereview

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/route"
)

// Discovery holds the AI-discovered route evidence from discovery.json.
type Discovery struct {
	Model                string  `json:"model"`
	Verdict              string  `json:"verdict"`
	Confidence           float64 `json:"confidence"`
	NeuronsUsed          int     `json:"neurons_used"`
	Reproducibility      string  `json:"reproducibility"`
	CheckpointThreshold  float64 `json:"checkpoint_threshold"`
	CapturedAt           string  `json:"captured_at"`
}

// Candidate represents a loaded AI-discovered route candidate from a candidate dir.
type Candidate struct {
	Dir       string
	Game      string
	Route     route.Route
	Recipe    gamerecipe.GameRecipe
	Status    string
	Discovery Discovery
}

// Load loads a candidate from a directory containing a route, recipe, status, and discovery.
// Errors if the recipe count != 1, or a required file is missing.
func Load(dir string) (Candidate, error) {
	// Load the recipe; must be exactly one.
	recipes, err := gamerecipe.Load(dir)
	if err != nil {
		return Candidate{}, fmt.Errorf("gamerecipe.Load: %w", err)
	}
	if len(recipes) != 1 {
		return Candidate{}, fmt.Errorf("expected exactly 1 recipe in %s, got %d", dir, len(recipes))
	}

	// Extract the single recipe: its key is the game ID.
	var game string
	var recipe gamerecipe.GameRecipe
	for k, v := range recipes {
		game = k
		recipe = v
		break
	}

	// Load the route.
	routePath := filepath.Join(dir, game+"-fixed.route.yaml")
	rt, err := route.Load(routePath)
	if err != nil {
		return Candidate{}, fmt.Errorf("route.Load: %w", err)
	}

	// Read and trim candidate.status.
	statusBytes, err := os.ReadFile(filepath.Join(dir, "candidate.status"))
	if err != nil {
		return Candidate{}, fmt.Errorf("read candidate.status: %w", err)
	}
	status := strings.TrimSpace(string(statusBytes))

	// Read and unmarshal discovery.json.
	discoveryBytes, err := os.ReadFile(filepath.Join(dir, "discovery.json"))
	if err != nil {
		return Candidate{}, fmt.Errorf("read discovery.json: %w", err)
	}
	var discovery Discovery
	if err := json.Unmarshal(discoveryBytes, &discovery); err != nil {
		return Candidate{}, fmt.Errorf("unmarshal discovery.json: %w", err)
	}

	return Candidate{
		Dir:       dir,
		Game:      game,
		Route:     rt,
		Recipe:    recipe,
		Status:    status,
		Discovery: discovery,
	}, nil
}

// CheckItem represents a single item in the trust checklist.
type CheckItem struct {
	Key       string
	Question  string
	Confirmed bool
	Note      string
}

// Checklist returns the five mandatory trust confirmation items, all initially unconfirmed.
func Checklist() []CheckItem {
	return []CheckItem{
		{
			Key:      "gpu_bound",
			Question: "scene is GPU-bound, not cap-bound",
			Confirmed: false,
		},
		{
			Key:       "checkpoint_unique",
			Question:  "the `expect:` checkpoint is unique to the scene (won't match a wrong load)",
			Confirmed: false,
		},
		{
			Key:       "no_rng",
			Question:  "no RNG in the measured view",
			Confirmed: false,
		},
		{
			Key:       "settings_match",
			Question:  "upscaler/frame-gen/VSync match what the bundle will claim",
			Confirmed: false,
		},
		{
			Key:       "save_choice_safe",
			Question:  "the save-swap/cloud choice is safe",
			Confirmed: false,
		},
	}
}

// Approvable returns true if the checklist is non-empty and all items are confirmed.
func Approvable(items []CheckItem) bool {
	if len(items) == 0 {
		return false
	}
	for _, item := range items {
		if !item.Confirmed {
			return false
		}
	}
	return true
}

// Review represents a recorded review decision over the checklist.
type Review struct {
	Reviewer string
	Decision string
	At       string
	Items    []CheckItem
}

// WriteReview writes a review record as indented JSON to <dir>/review.json.
func WriteReview(dir string, r Review) error {
	data, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal review: %w", err)
	}
	reviewPath := filepath.Join(dir, "review.json")
	if err := os.WriteFile(reviewPath, data, 0o644); err != nil {
		return fmt.Errorf("write review.json: %w", err)
	}
	return nil
}
