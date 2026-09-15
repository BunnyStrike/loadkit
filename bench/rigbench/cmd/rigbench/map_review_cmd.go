// This file backs `rigbench map review`, the CLI gate that resolves a
// capabilities artifact's unresolved critical settings by hand. It loads an
// artifact `rigbench map` already wrote, walks CriticalUnresolved, shows the
// operator each setting's read/config/confidence/menu-path, captures a
// confirm/correct/reject decision per setting, promotes confirmed criticals
// to human_confirmed (stamped with reviewer + timestamp), and saves the
// artifact back out.
//
// reviewMap is the pure, testable core: it never touches stdin/stdout or the
// filesystem itself, taking a decide function instead so the walk logic is
// unit-testable with a scripted decider. runMapReview is the CLI shell: it
// parses flags, loads the artifact, drives reviewMap with a real stdin
// prompt, saves, and reports whether the map is now trusted.
package main

import (
	"bufio"
	"flag"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/capmap"
)

// reviewDecision is the operator's answer for one critical setting.
// Confirm=false leaves the field unresolved (still needs_confirm, or
// whatever status it already carried) — a rejection is not a guess.
type reviewDecision struct {
	Value   string
	Confirm bool
}

// reviewMap resolves the map's unresolved critical settings via decide,
// stamping human_confirmed + reviewer/time on each confirmed one. Non-critical
// settings and already-confirmed criticals are left untouched. A non-Confirm
// decision leaves the field unresolved, so the map stays untrusted — the gate
// is a checkpoint, not a rubber stamp.
func reviewMap(g capmap.GameCapabilities, reviewer, now string, decide func(capmap.Setting) reviewDecision) capmap.GameCapabilities {
	for _, i := range g.CriticalUnresolved() {
		d := decide(g.Settings[i])
		if !d.Confirm {
			continue
		}
		g.Settings[i].Current = d.Value
		g.Settings[i].Status = capmap.StatusHumanConfirmed
		g.Settings[i].ConfirmedBy = reviewer
		g.Settings[i].ConfirmedAt = now
	}
	return g
}

// runMapReview parses `rigbench map review` flags, loads the capabilities
// artifact at --file, walks its unresolved critical settings prompting the
// operator on stdin for each, saves the result back to --file, and reports
// whether the map is now trusted.
func runMapReview(args []string) int {
	fs := flag.NewFlagSet("map review", flag.ContinueOnError)
	file := fs.String("file", "", "path to the capabilities artifact to review (required)")
	reviewer := fs.String("reviewer", os.Getenv("USER"), "recorded as confirmed_by on each promoted setting")
	fs.Usage = func() {
		fmt.Fprintf(os.Stderr, `usage: rigbench map review --file PATH [flags]

Loads a capabilities artifact, walks its unresolved critical settings, and
prompts the operator to confirm, correct, or reject each one. A confirmed or
corrected setting is promoted to human_confirmed (stamped with --reviewer and
the current time) and the artifact is saved back to --file.

flags:
`)
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *file == "" {
		fmt.Fprintln(os.Stderr, "rigbench map review: --file is required")
		fs.Usage()
		return 2
	}

	g, err := capmap.Load(*file)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench map review: loading --file:", err)
		return 1
	}

	if len(g.CriticalUnresolved()) == 0 {
		fmt.Println("rigbench map review: already trusted")
		return 0
	}

	scanner := bufio.NewScanner(os.Stdin)
	decide := func(s capmap.Setting) reviewDecision {
		fmt.Printf("%s [read=%s config=%s conf=%.2f menu=%s] — confirm value (enter to accept read, type to correct, 'r' to reject): ",
			s.Name, s.Current, s.ConfigValue, s.Confidence, s.MenuPath)
		if !scanner.Scan() {
			// stdin closed/EOF: treat as a rejection rather than guessing.
			return reviewDecision{Confirm: false}
		}
		line := strings.TrimSpace(scanner.Text())
		switch {
		case line == "":
			return reviewDecision{Value: s.Current, Confirm: true}
		case line == "r" || line == "reject":
			return reviewDecision{Confirm: false}
		default:
			return reviewDecision{Value: line, Confirm: true}
		}
	}

	g = reviewMap(g, *reviewer, time.Now().UTC().Format(time.RFC3339), decide)

	if err := g.Save(*file); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench map review: saving --file:", err)
		return 1
	}

	trusted := g.Trusted()
	fmt.Printf("trusted: %v\n", trusted)
	if !trusted {
		fmt.Println("remaining unresolved critical settings:")
		for _, i := range g.CriticalUnresolved() {
			fmt.Printf("  - %s\n", g.Settings[i].Name)
		}
	}
	return 0
}
