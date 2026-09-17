// This file backs `rigbench route review`, the AI route-authoring human
// trust gate (slice 5). It loads an AI-discovered route candidate emitted by
// `rigbench route nav` (internal/routeauthor.EmitCandidate, via
// internal/routereview.Load), presents its evidence (discovery verdict,
// checkpoint reference PNG(s), recipe notes + checkpoint region/threshold,
// and the route's step tokens) to the operator, walks the five mandatory
// trust-checklist questions (internal/routereview.Checklist), and on all-five
// affirmed plus an explicit promote confirmation, copies the candidate into
// the real routes/ and recipes/games/ directories
// (internal/routereview.Promote) and flips its status to approved. Any other
// outcome — a checklist item not confirmed, or the promote prompt declined —
// records a rejection (review.json Decision="rejected" +
// candidate.status="rejected") and changes nothing else.
//
// This command NEVER seals, publishes, or calls any bundle/couchrig code, and
// makes no model calls of its own — it is a pure human-in-the-loop gate over
// evidence `route nav` already captured. Approval only clears the route to
// RUN; capture_source=imported is sealed later, when the promoted route is
// actually executed.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/navloop"
	"github.com/bunnystrike/rigbench/internal/routereview"
)

// confirmFromLine parses one checklist answer. A line starting with y/yes
// (case-insensitive) confirms, with any trailing text kept as the note; n/no,
// blank, or anything else does NOT confirm (the whole line is kept as the note
// so a reason for a "no" is recorded). This is the yes/no gate for the route
// review's five mandatory trust confirmations — distinct from the settings
// review's accept/reject/correct parser.
func confirmFromLine(line string) (bool, string) {
	trimmed := strings.TrimSpace(line)
	lower := strings.ToLower(trimmed)
	if lower == "y" || lower == "yes" {
		return true, ""
	}
	if strings.HasPrefix(lower, "y ") || strings.HasPrefix(lower, "yes ") {
		_, rest, _ := strings.Cut(trimmed, " ")
		return true, strings.TrimSpace(rest)
	}
	return false, trimmed
}

// printTranscriptSummary reads a navloop session-transcript.json at path and
// prints a compact per-turn summary. Best-effort: any read/parse error is
// reported but never fatal to the review — the transcript is supplementary
// evidence, not a requirement.
func printTranscriptSummary(path string) {
	data, err := os.ReadFile(path)
	if err != nil {
		fmt.Printf("  (transcript unreadable: %v)\n", err)
		return
	}
	var tr navloop.Transcript
	if err := json.Unmarshal(data, &tr); err != nil {
		fmt.Printf("  (transcript unparseable: %v)\n", err)
		return
	}
	fmt.Printf("  game=%s plan_model=%s started_at=%s turns=%d\n", tr.Game, tr.PlanModel, tr.StartedAt, len(tr.Turns))
	for i, t := range tr.Turns {
		fmt.Printf("    [%d] sub_goal=%s class=%s (%.2f) action=%q\n", i, t.SubGoal, t.Class, t.Confidence, t.Action)
	}
}

// resolveCandidateDir resolves the candidate directory from either --candidate
// directly, or --game joined onto --candidates-dir.
func resolveCandidateDir(candidate, game, candidatesDir string) (string, error) {
	if candidate != "" {
		return candidate, nil
	}
	if game != "" {
		return filepath.Join(candidatesDir, game), nil
	}
	return "", fmt.Errorf("either --candidate or --game must be set")
}

// runRouteReview parses `rigbench route review` flags, loads an AI-discovered
// route candidate, presents its evidence, walks the five mandatory trust
// checklist items on stdin, and on all-affirmed plus an explicit promote
// confirmation, promotes the candidate into the real routes/recipes
// directories. Any other outcome records a rejection. See the file doc for
// the full behavior contract.
func runRouteReview(args []string) int {
	fs := flag.NewFlagSet("route review", flag.ContinueOnError)
	candidate := fs.String("candidate", "", "candidate directory to review (or use --game + --candidates-dir)")
	game := fs.String("game", "", "game id; resolves the candidate dir as --candidates-dir/--game")
	candidatesDir := fs.String("candidates-dir", "routes/_candidates", "base directory candidate dirs live under (used with --game)")
	reviewer := fs.String("reviewer", os.Getenv("USER"), "recorded as the review's Reviewer")
	routesDir := fs.String("routes-dir", "routes", "directory to promote the approved route into")
	recipesDir := fs.String("recipes-dir", "recipes/games", "directory to promote the approved recipe + checkpoint(s) into")
	transcript := fs.String("transcript", "", "optional path to a session-transcript.json to summarize as supplementary evidence")
	fs.Usage = func() {
		fmt.Fprintf(os.Stderr, `usage: rigbench route review --candidate DIR [flags]
       rigbench route review --game ID [--candidates-dir DIR] [flags]

Loads an AI-discovered route candidate, presents its evidence (discovery
verdict, checkpoint reference PNG(s), recipe notes + checkpoint
region/threshold, route step tokens), walks the five mandatory trust
checklist questions, and on all-affirmed plus an explicit promote
confirmation, copies the candidate into --routes-dir and --recipes-dir and
flips its status to approved. Any other outcome (an unconfirmed checklist
item, or a declined promote prompt) records a rejection and changes nothing
else. Never seals, publishes, or calls any bundle/couchrig code.

flags:
`)
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}

	if *reviewer == "" {
		*reviewer = "unknown"
	}

	dir, err := resolveCandidateDir(*candidate, *game, *candidatesDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench route review:", err)
		fs.Usage()
		return 2
	}

	c, err := routereview.Load(dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench route review: loading candidate:", err)
		return 1
	}

	if c.Status == "approved" {
		fmt.Printf("rigbench route review: %s already approved; nothing to do\n", dir)
		return 0
	}

	// --- Evidence ---
	fmt.Printf("rigbench route review: candidate %s (game=%s)\n", dir, c.Game)
	fmt.Println("discovery:")
	fmt.Printf("  verdict:         %s\n", c.Discovery.Verdict)
	fmt.Printf("  confidence:      %.2f\n", c.Discovery.Confidence)
	fmt.Printf("  reproducibility: %s\n", c.Discovery.Reproducibility)
	fmt.Printf("  model:           %s\n", c.Discovery.Model)
	fmt.Printf("  neurons_used:    %d\n", c.Discovery.NeuronsUsed)
	fmt.Printf("  captured_at:     %s\n", c.Discovery.CapturedAt)

	if platform, ok := c.Recipe.Platforms["linux"]; ok {
		if c.Recipe.Notes != "" {
			fmt.Printf("recipe notes: %s\n", c.Recipe.Notes)
		}
		if len(platform.Checkpoints) == 0 {
			fmt.Println("checkpoints: (none)")
		} else {
			fmt.Println("checkpoints:")
			for _, cp := range platform.Checkpoints {
				refPath := filepath.Join(c.Dir, cp.Reference)
				fmt.Printf("  - %s: reference=%s region=%v threshold=%.4f aspect=%s\n", cp.Name, refPath, cp.Region, cp.Threshold, cp.Aspect)
				fmt.Println("      (open the reference PNG above externally to inspect it)")
			}
		}
	} else {
		fmt.Println("recipe: (no linux platform section)")
	}

	fmt.Println("route steps:")
	for i, s := range c.Route.Steps {
		fmt.Printf("  [%d] %s\n", i, s.Token)
	}

	if *transcript != "" {
		fmt.Println("transcript summary:")
		printTranscriptSummary(*transcript)
	}

	// --- Checklist ---
	items := routereview.Checklist()
	lines := startLineReader(os.Stdin)
	for i := range items {
		fmt.Printf("\n%s\n  [y = confirm (optionally + note); anything else = not confirmed]: ", items[i].Question)
		line, err := readLine(lines, 120*time.Second)
		if err != nil {
			fmt.Fprintf(os.Stderr, "\nrigbench route review: %v; treating remaining items as not confirmed\n", err)
			break
		}
		confirmed, note := confirmFromLine(line)
		items[i].Confirmed = confirmed
		items[i].Note = note
	}

	review := routereview.Review{
		Reviewer: *reviewer,
		At:       time.Now().UTC().Format(time.RFC3339),
		Items:    items,
	}

	approvable := routereview.Approvable(items)
	promoted := false
	if approvable {
		fmt.Println("\nsummary: all checklist items confirmed.")
		fmt.Printf("promote to %s + %s? (y/N): ", *routesDir, *recipesDir)
		line, err := readLine(lines, 120*time.Second)
		if err != nil {
			fmt.Fprintf(os.Stderr, "\nrigbench route review: %v; not promoting\n", err)
		} else {
			confirmed, _ := confirmFromLine(line)
			promoted = confirmed
		}
	}

	if approvable && promoted {
		review.Decision = "approved"
		if err := routereview.WriteReview(c.Dir, review); err != nil {
			fmt.Fprintln(os.Stderr, "rigbench route review: writing review.json:", err)
			return 1
		}
		routePath, recipePath, err := routereview.Promote(c, *routesDir, *recipesDir, *reviewer, review.At)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench route review: promoting:", err)
			return 1
		}
		fmt.Printf("rigbench route review: promoted route: %s\n", routePath)
		fmt.Printf("rigbench route review: promoted recipe: %s\n", recipePath)
		fmt.Println("rigbench route review: approval only clears the route to RUN; capture_source=imported is sealed later, when it is actually executed — never here.")
		return 0
	}

	review.Decision = "rejected"
	if err := routereview.WriteReview(c.Dir, review); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench route review: writing review.json:", err)
		return 1
	}
	if err := os.WriteFile(filepath.Join(c.Dir, "candidate.status"), []byte("rejected\n"), 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench route review: writing candidate.status:", err)
		return 1
	}
	fmt.Print(rejectionMessage(items))
	return 1
}

// rejectionMessage formats the operator-facing explanation for a rejected
// review. When one or more checklist items were not confirmed, it lists
// them. Otherwise the checklist was fully affirmed and the rejection came
// from the operator declining (or timing out on) the final promote
// confirmation — listing zero unconfirmed items would be confusing, so this
// prints a message naming that case instead.
func rejectionMessage(items []routereview.CheckItem) string {
	var unconfirmed []string
	for _, item := range items {
		if !item.Confirmed {
			unconfirmed = append(unconfirmed, item.Key)
		}
	}
	if len(unconfirmed) == 0 {
		return "rigbench route review: promotion declined; candidate left unpromoted (status: rejected)\n"
	}
	var b strings.Builder
	b.WriteString("rigbench route review: rejected. unconfirmed items:\n")
	for _, key := range unconfirmed {
		fmt.Fprintf(&b, "  - %s\n", key)
	}
	return b.String()
}
