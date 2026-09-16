package routeauthor

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/route"
)

// EmitOptions carries everything EmitCandidate needs to write a reviewable
// fixed-route candidate: the distilled route + checkpoint (Tasks 1-3's
// output), plus the provenance/recipe fields that turn them into the SAME
// on-disk shapes route.Load/gamerecipe.Load already parse (§4 of the design
// spec) — a reviewed candidate becomes a real recipe by editing, not
// translation.
type EmitOptions struct {
	Dir         string
	Game        string
	AppID       string
	Model       string
	ProcessName string
	SaveParent  string
	CuratedSave string
	Route       route.Route
	Checkpoint  gamerecipe.Checkpoint

	Reproducibility string
	Verdict         string
	Confidence      float64
	NeuronsUsed     int
	CapturedAt      string
}

// discoveryRecord is the authoring-time-only metadata written to
// discovery.json — never part of the sealed bundle (§4).
type discoveryRecord struct {
	Model               string  `json:"model"`
	Verdict             string  `json:"verdict"`
	Confidence          float64 `json:"confidence"`
	NeuronsUsed         int     `json:"neurons_used"`
	Reproducibility     string  `json:"reproducibility"`
	CheckpointThreshold float64 `json:"checkpoint_threshold"`
	CapturedAt          string  `json:"captured_at"`
}

// EmitCandidate writes the candidate artifacts to o.Dir: the route.yaml (with
// a provenance comment header, route.Load-parseable), the recipe.yaml
// (gamerecipe.Load-parseable, kind: fixed_route), candidate.status
// ("unreviewed"), and discovery.json. The checkpoint reference PNG is written
// separately by AuthorCheckpoint. Returns the first write error.
func EmitCandidate(o EmitOptions) error {
	if err := os.MkdirAll(o.Dir, 0o755); err != nil {
		return fmt.Errorf("routeauthor: emit candidate dir %s: %w", o.Dir, err)
	}

	routePath := filepath.Join(o.Dir, o.Game+"-fixed.route.yaml")
	if err := os.WriteFile(routePath, []byte(routeYAML(o)), 0o644); err != nil {
		return fmt.Errorf("routeauthor: write %s: %w", routePath, err)
	}

	recipePath := filepath.Join(o.Dir, o.Game+".yaml")
	if err := os.WriteFile(recipePath, []byte(recipeYAML(o)), 0o644); err != nil {
		return fmt.Errorf("routeauthor: write %s: %w", recipePath, err)
	}

	statusPath := filepath.Join(o.Dir, "candidate.status")
	if err := os.WriteFile(statusPath, []byte("unreviewed\n"), 0o644); err != nil {
		return fmt.Errorf("routeauthor: write %s: %w", statusPath, err)
	}

	discovery := discoveryRecord{
		Model:               o.Model,
		Verdict:             o.Verdict,
		Confidence:          o.Confidence,
		NeuronsUsed:         o.NeuronsUsed,
		Reproducibility:     o.Reproducibility,
		CheckpointThreshold: o.Checkpoint.Threshold,
		CapturedAt:          o.CapturedAt,
	}
	b, err := json.MarshalIndent(discovery, "", "  ")
	if err != nil {
		return fmt.Errorf("routeauthor: marshal discovery.json: %w", err)
	}
	discoveryPath := filepath.Join(o.Dir, "discovery.json")
	if err := os.WriteFile(discoveryPath, b, 0o644); err != nil {
		return fmt.Errorf("routeauthor: write %s: %w", discoveryPath, err)
	}

	return nil
}

// routeYAML templates the candidate route.yaml: a provenance comment header
// (must contain the literal "AI-DISCOVERED CANDIDATE" plus model/date/
// verdict/reproducibility and the human-MUST-verify line, per spec §4) then
// an ordinary route.Route body. Steps render as scalars ("- btn:a") except
// expect: steps carrying recovery, which render as the mapping form
// route.Step.UnmarshalYAML parses ({expect, on_fail, retries}).
func routeYAML(o EmitOptions) string {
	var b strings.Builder
	fmt.Fprintf(&b, "name: %s\n", o.Route.Name)
	fmt.Fprintf(&b, "# AI-DISCOVERED CANDIDATE — NOT reviewed, NOT sealed. Model %s, %s.\n", o.Model, o.CapturedAt)
	fmt.Fprintf(&b, "# Verdict: %s. Reproducibility: %s. Discovery confidence: %.2f.\n", o.Verdict, o.Reproducibility, o.Confidence)
	b.WriteString("# Human MUST verify: scene is GPU-bound (not cap-bound), checkpoint is scene-unique, no RNG in view.\n")
	b.WriteString("steps:\n")
	for _, s := range o.Route.Steps {
		if name, ok := route.IsExpect(s.Token); ok && (len(s.OnFail) > 0 || s.Retries > 0) {
			fmt.Fprintf(&b, "  - expect: %s\n", name)
			if len(s.OnFail) > 0 {
				fmt.Fprintf(&b, "    on_fail: [%s]\n", strings.Join(s.OnFail, ", "))
			}
			fmt.Fprintf(&b, "    retries: %d\n", s.Retries)
			continue
		}
		fmt.Fprintf(&b, "  - %s\n", s.Token)
	}
	return b.String()
}

// recipeYAML templates the candidate recipe.yaml: a kind: fixed_route
// gamerecipe.GameRecipe (per spec §4), pre-filled from the discovery session
// with every AI-filled field marked in the notes block for operator review.
func recipeYAML(o EmitOptions) string {
	var b strings.Builder
	fmt.Fprintf(&b, "id: %s\n", o.Game)
	fmt.Fprintf(&b, "appid: %q\n", o.AppID)
	b.WriteString("kind: fixed_route\n")
	b.WriteString("notes: |\n")
	fmt.Fprintf(&b, "  AI-DISCOVERED CANDIDATE — model %s, %s. Verdict: %s. Reproducibility: %s.\n", o.Model, o.CapturedAt, o.Verdict, o.Reproducibility)
	b.WriteString("  NOT reviewed. Human MUST verify the scene is GPU-bound, the checkpoint is scene-unique,\n")
	b.WriteString("  and there is no RNG in view before this recipe is trusted.\n")
	b.WriteString("\n")
	b.WriteString("  OPERATOR SETUP (one-time, before the first run):\n")
	b.WriteString("  1. AI-DISCOVERED — verify: MangoHud launch options are armed for this game.\n")
	b.WriteString("  2. AI-DISCOVERED — verify: process_name, save_parent, and curated_save below\n")
	b.WriteString("     match the installed game; curate the benchmark save if curated_save is a stub.\n")
	b.WriteString("platforms:\n")
	b.WriteString("  linux:\n")
	fmt.Fprintf(&b, "    process_name: %q\n", o.ProcessName)
	fmt.Fprintf(&b, "    route: %s-fixed\n", o.Game)
	fmt.Fprintf(&b, "    save_parent: %q\n", o.SaveParent)
	fmt.Fprintf(&b, "    curated_save: %q\n", o.CuratedSave)
	b.WriteString("    checkpoints:\n")
	fmt.Fprintf(&b, "      - name: %s\n", o.Checkpoint.Name)
	fmt.Fprintf(&b, "        reference: %s\n", o.Checkpoint.Reference)
	fmt.Fprintf(&b, "        region: [%s]\n", joinFloats(o.Checkpoint.Region[:]))
	fmt.Fprintf(&b, "        threshold: %g\n", o.Checkpoint.Threshold)
	fmt.Fprintf(&b, "        aspect: %q\n", o.Checkpoint.Aspect)
	normalizeTo := o.Checkpoint.NormalizeTo
	if normalizeTo == "" {
		normalizeTo = "frame"
	}
	fmt.Fprintf(&b, "        normalize_to: %s\n", normalizeTo)
	return b.String()
}

// joinFloats renders a []float64 as a comma-separated YAML flow-sequence body.
func joinFloats(vals []float64) string {
	parts := make([]string, len(vals))
	for i, v := range vals {
		parts[i] = fmt.Sprintf("%g", v)
	}
	return strings.Join(parts, ", ")
}
