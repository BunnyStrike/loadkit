// This file backs `rigbench route nav`, the AI route-authoring nav-loop
// orchestration command (slice 2). It wires internal/navloop's pure
// observe→plan→act→verify engine to the real device hooks (gamescopectl
// capture, the input-serve socket, Workers AI vision) and runs it for G1
// (main menu) then G3 (gameplay) — see internal/navloop's own doc — INSIDE
// the save guard, so the game is never launched without the operator's real
// saves backed up first.
//
// runNavSession is the pure-ish core: everything it touches (launch,
// isolation verification, the loop itself, the clock, the save guard) is a
// field on navDeps, so the session driver is unit-tested with fakes and
// carries no direct dependency on Steam, gamescopectl, the input-serve
// socket, or Workers AI. runNav is the CLI shell: it parses flags, builds
// the real navDeps (matching map_cmd.go's captureShot/sendInputSteps and
// fixedroute_cmd.go's saveswap/cloudGuardFor/stopGame), runs the session,
// and writes the transcript. It deliberately does NOT wire
// fixedroute_cmd.go's verifySaveIsolation here — see the VerifyIsolation
// comment in runNav below for why that check doesn't apply to this path.
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/bunnystrike/rigbench/internal/capbound"
	"github.com/bunnystrike/rigbench/internal/gamerun"
	"github.com/bunnystrike/rigbench/internal/navloop"
	"github.com/bunnystrike/rigbench/internal/routeauthor"
	"github.com/bunnystrike/rigbench/internal/saveswap"
	"github.com/bunnystrike/rigbench/internal/scenehunt"
	"github.com/bunnystrike/rigbench/internal/steam"
	"github.com/bunnystrike/rigbench/internal/vision"
)

// navDeps is everything runNavSession needs, as small seams so the session
// driver is testable without Steam, gamescopectl, an input-serve socket, or
// Workers AI.
type navDeps struct {
	LoopDeps        navloop.Deps
	Launch          func() error
	VerifyIsolation func() error
	LoadWaitMs      int
	Now             func() time.Time
	Wall            time.Duration
	Goals           []navloop.SubGoal
	Guard           func(body func() error) error // wraps launch+loop (+ hunt, when set) in the save guard
	// Hunt is the optional G4 scene-hunt continuation (slice 3). Left nil for
	// the slice-2 G1->G3-only path (and by every existing test's navDeps
	// literal, which never sets it). When set, runNavSession calls it INSIDE
	// the same Guard body as the G1->G3 loop, and only once the G1->G3
	// session itself reached its last goal — never on a gave_up/aborted G3.
	Hunt func(tr *navloop.Transcript) (*scenehunt.SceneCandidate, navloop.Outcome)
	// PostHunt is the optional slice-4 continuation: author the checkpoint,
	// distill the route, optionally prove reproducibility via re-runs, and
	// emit the candidate. Left nil unless d.Hunt is also set (mirrors Hunt's
	// own nil-by-default pattern, and every existing test's navDeps literal
	// never sets it). runNavSession calls it INSIDE the same Guard body as
	// Hunt, and only when Hunt returned an ACCEPTED candidate
	// (out.Status=="reached" with cand non-nil) — NEVER on a gave-up hunt.
	// This must run inside the guard because a re-run relaunches the game
	// (see rerunCheckpoint), which is exactly the operation the save guard
	// exists to protect. It reports results via its own closure (runNav
	// wires it as a closure over local result variables) rather than a
	// return value, so runNavSession's signature stays unchanged for every
	// existing caller/test.
	PostHunt func(tr *navloop.Transcript, cand *scenehunt.SceneCandidate)
}

// runNavSession is the device/network-free core: it runs the launch + nav loop
// (and, when d.Hunt is set and G1->G3 reached, the G4 scene-hunt) INSIDE the
// save guard so the game is never launched without the user's saves backed
// up. Any guard/launch/verify failure is returned as an aborted Outcome. The
// second return value is the scene candidate d.Hunt found, nil unless the
// hunt ran.
func runNavSession(game, planModel string, d navDeps, tr *navloop.Transcript) (navloop.Outcome, *scenehunt.SceneCandidate) {
	tr.Game = game
	tr.PlanModel = planModel
	var out navloop.Outcome
	var cand *scenehunt.SceneCandidate
	gerr := d.Guard(func() error {
		if err := d.Launch(); err != nil {
			out = navloop.Outcome{Status: "aborted", Reason: fmt.Sprintf("launch: %v", err)}
			return nil // guard cleanup still runs; not a guard failure
		}
		d.LoopDeps.Sleep(d.LoadWaitMs)
		if d.VerifyIsolation != nil {
			if err := d.VerifyIsolation(); err != nil {
				out = navloop.Outcome{Status: "aborted", Reason: fmt.Sprintf("save isolation: %v", err)}
				return nil
			}
		}
		out = navloop.RunSession(d.LoopDeps, d.Goals, d.Now, d.Wall, tr)
		if out.Status == "reached" && d.Hunt != nil {
			cand, out = d.Hunt(tr)
		}
		if out.Status == "reached" && cand != nil && d.PostHunt != nil {
			d.PostHunt(tr, cand)
		}
		return nil
	})
	if gerr != nil {
		return navloop.Outcome{Status: "aborted", Reason: fmt.Sprintf("save guard: %v", gerr)}, nil
	}
	return out, cand
}

// runNav parses `rigbench route nav` flags, wires the real navDeps (gamescopectl
// capture, the input-serve socket, Workers AI vision, the save guard reusing
// fixedroute_cmd.go's saveswap/cloudGuardFor/stopGame/verifySaveIsolation),
// runs the session for G1 then G3, and writes the transcript.
func runNav(args []string) int {
	fs := flag.NewFlagSet("route nav", flag.ContinueOnError)
	appid := fs.String("appid", "", "Steam appid of the game to navigate (required)")
	saveDir := fs.String("save-dir", "", "the game's save directory to guard (required)")
	socketPath := fs.String("socket", defaultSocketPath, "unix domain socket of a running 'rigbench input serve'")
	planModel := fs.String("plan-model", "@cf/google/gemma-4-26b-a4b-it", "Workers AI model id for action proposals")
	classifyModel := fs.String("classify-model", "@cf/google/gemma-4-26b-a4b-it", "Workers AI model id for screen classification")
	neuronCap := fs.Int("neuron-cap", 20000, "per-session Workers AI neuron budget (<=0 = unlimited)")
	wallTimeout := fs.Duration("wall-timeout", 20*time.Minute, "session wall-clock budget")
	loadWait := fs.Duration("load-wait", 90*time.Second, "how long to wait after launch before the first capture")
	steamOffline := fs.Bool("steam-offline", false, "operator affirms Steam is in Offline Mode (see cloudGuardFor)")
	shotDir := fs.String("shot-dir", "nav-shots", "directory to write capture screenshots into")
	outDir := fs.String("out", "nav-sessions", "directory to write the session transcript into")
	process := fs.String("process", "", "process name to wait/kill on stop (see stopGame)")
	mangohudLogDir := fs.String("mangohud-log-dir", "", "MangoHud log directory; when set, continue past G3 into G4 scene-hunting")
	capabilities := fs.String("capabilities", "", "path to the slice-1 capabilities artifact (for VSync/frame-cap config facts)")
	refreshHz := fs.Int("refresh-hz", 60, "the display's refresh rate, for G4 cap-bound classification")
	sampleWindow := fs.Duration("sample-window", 8*time.Second, "MangoHud sampling window per G4 scene mark")
	perturbToken := fs.String("perturb-token", "axis:rx:0.7:500", "G4 deterministic perturbation input token")
	huntSteps := fs.Int("hunt-steps", 40, "G4 scene-hunt step budget")
	maxCandidates := fs.Int("max-candidates", 6, "G4 max scene candidates before giving up")
	captureSecs := fs.Int("capture-secs", 60, "slice-4: measured capture window (seconds) distilled into the candidate route")
	checkpointRegion := fs.String("checkpoint-region", "0.2,0.2,0.8,0.8", "slice-4: determinism checkpoint region as x0,y0,x1,y1 fractions of the frame")
	reruns := fs.Int("reruns", 0, "slice-4: number of times to relaunch and replay the distilled route to prove reproducibility (0 = skip; emits unproven)")
	rerunMargin := fs.Float64("rerun-margin", 1.5, "slice-4: multiplier applied to the worst re-run diff when calibrating the checkpoint threshold")
	candidatesDir := fs.String("candidates-dir", "routes/_candidates", "slice-4: directory candidate route/recipe/checkpoint artifacts are written under (per-appid subdir)")
	fs.Usage = func() {
		fmt.Fprintf(os.Stderr, `usage: rigbench route nav --appid ID --save-dir DIR [flags]

Runs the AI nav loop's observe→plan→act→verify engine for G1 (main menu)
then G3 (gameplay), inside the save guard, so the game is never launched
without the operator's real saves backed up first. When --mangohud-log-dir
is set and G3 is reached, continues into G4 scene-hunting (find a demanding,
GPU-bound vantage) and writes a scene-candidate report. When G4 ACCEPTS a
candidate, continues further still: authors a determinism checkpoint,
distills a fixed route, optionally proves reproducibility with --reruns
re-runs (each one relaunches the game, inside the save guard), and emits a
reviewable candidate under --candidates-dir/<appid> for the human review gate.

flags:
`)
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *appid == "" || *saveDir == "" {
		fmt.Fprintln(os.Stderr, "rigbench route nav: --appid and --save-dir are required")
		fs.Usage()
		return 2
	}
	checkpointRegionVal, err := parseRegionFlag(*checkpointRegion)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench route nav: --checkpoint-region:", err)
		return 2
	}

	accountID := os.Getenv("CLOUDFLARE_ACCOUNT_ID")
	apiToken := os.Getenv("CLOUDFLARE_API_TOKEN")
	if accountID == "" || apiToken == "" {
		fmt.Fprintln(os.Stderr, "rigbench route nav: CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must both be set")
		return 1
	}

	client := vision.NewClient(nil, accountID, apiToken)
	reader := &vision.Reader{R: client, ClassifyModel: *classifyModel, PlanModel: *planModel}
	budget := vision.NewBudget(*neuronCap)

	scratchDir, err := os.MkdirTemp("", "rigbench-nav-scratch-")
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench route nav: creating scratch save dir:", err)
		return 1
	}
	defer os.RemoveAll(scratchDir)

	saves := saveswap.New(*saveDir)
	cloud := cloudGuardFor(false, *steamOffline)

	// Slice-4 continuation results (author checkpoint -> distill -> optional
	// re-run proof -> emit candidate). Populated by d.PostHunt's closure
	// below, which runs INSIDE the save guard (re-runs relaunch the game —
	// see navDeps.PostHunt's own doc) — these locals carry the outcome back
	// out to the print/exit-code tail after runNavSession returns, without
	// changing runNavSession's own signature.
	var candDir, candVerdict, candReproducibility string
	var candNeurons int
	var authorErr error

	d := navDeps{
		LoopDeps: navloop.Deps{
			Capture:   func(label string) (string, error) { return captureShot(*shotDir, label) },
			ReadImage: os.ReadFile,
			Classify:  func(img []byte) (vision.Classification, int, error) { return reader.Classify(img) },
			Propose: func(img []byte, transcript, goal string) (vision.Action, int, error) {
				return reader.Propose(img, transcript, goal)
			},
			Send:          func(steps string) error { return sendInputSteps(*socketPath, steps) },
			Sleep:         func(ms int) { time.Sleep(time.Duration(ms) * time.Millisecond) },
			Budget:        budget,
			DismissTokens: []string{"btn:b", "key:esc"},
			MaxStalls:     3,
		},
		Launch: func() error {
			_ = stopGame(*appid, *process)
			return steam.Launch(*appid)
		},
		// VerifyIsolation is deliberately left nil (unset) here, not wired to
		// verifySaveIsolation as fixed_route does. verifySaveIsolation treats ANY
		// file in the live save dir not present in the baseline as evidence that
		// Steam Cloud re-synced the operator's real saves in — that check is sound
		// against fixed_route's curated baseline, which is expected to be static,
		// but wrong here: scratchDir starts EMPTY, and a legitimate New-Game launch
		// itself writes fresh profile/config files into the save dir, so this would
		// false-positive-abort nearly every game. New-Game-nav save-safety instead
		// rests entirely on gamerun.WithSaveGuard's backup->restore + cloud-disable
		// (refuse-if-impossible) below. A cloud-resync-aware isolation check for the
		// New-Game path (one that can tell "cloud re-synced a real save" apart from
		// "the new game wrote its own fresh files") is a slice-3 item pending
		// hardware validation. runNavSession already guards on d.VerifyIsolation
		// != nil, so leaving this nil is handled cleanly with no loop/launch change.
		LoadWaitMs: int(loadWait.Milliseconds()),
		Now:        time.Now,
		Wall:       *wallTimeout,
		Goals: []navloop.SubGoal{
			{Name: "G1", Target: vision.ClassMainMenu, StepBudget: 40, ConfidenceFloor: 0.7},
			{Name: "G3", Target: vision.ClassGameplay, StepBudget: 60, ConfidenceFloor: 0.7},
		},
		Guard: func(body func() error) error {
			return gamerun.WithSaveGuard(saves, cloud, scratchDir, body)
		},
	}

	// G4 scene-hunt continuation (slice 3): only wired when --mangohud-log-dir
	// is set. d.Hunt stays nil otherwise, so runNavSession behaves exactly as
	// slice 2 (stop at G3) — see navDeps.Hunt's own doc.
	if *mangohudLogDir != "" {
		huntDeps := scenehunt.Deps{
			Capture:      func(label string) (string, error) { return captureShot(*shotDir, label) },
			ReadImage:    os.ReadFile,
			ProposeScene: reader.ProposeScene,
			Send:         func(steps string) error { return sendInputSteps(*socketPath, steps) },
			Sleep:        func(ms int) { time.Sleep(time.Duration(ms) * time.Millisecond) },
			Sample: func(w int) (capbound.Sample, error) {
				return sampleMangoHud(*mangohudLogDir, w, time.Now)
			},
			Budget:         budget, // the SAME shared budget as G1->G3
			CapConfig:      capConfigFromArtifact(*capabilities, *refreshHz),
			PerturbToken:   *perturbToken,
			SampleWindowMs: int(sampleWindow.Milliseconds()),
			StepBudget:     *huntSteps,
			MaxCandidates:  *maxCandidates,
		}
		d.Hunt = func(tr *navloop.Transcript) (*scenehunt.SceneCandidate, navloop.Outcome) {
			return scenehunt.Hunt(huntDeps, tr)
		}

		// Slice-4 continuation: only reachable when d.Hunt is wired (mirrors
		// d.Hunt's own gating) and only ever invoked by runNavSession after an
		// ACCEPTED candidate (see navDeps.PostHunt's own doc). Author the
		// determinism checkpoint from the vantage shot, distill the nav
		// session into a fixed route, optionally prove reproducibility with
		// --reruns re-runs (each one relaunches the game — this whole closure
		// runs inside the guard for exactly that reason), then emit the
		// candidate. Any authoring/emit error is recorded in authorErr rather
		// than returned (PostHunt has no return value — see its own doc) so
		// the guard body still completes its cleanup normally.
		d.PostHunt = func(tr *navloop.Transcript, cand *scenehunt.SceneCandidate) {
			dir := filepath.Join(*candidatesDir, *appid)
			checkpointName := *appid + "-scene"
			cp, err := routeauthor.AuthorCheckpoint(cand.Shot, dir, checkpointName, checkpointRegionVal, routeauthor.DefaultUnprovenThreshold)
			if err != nil {
				authorErr = fmt.Errorf("authoring checkpoint: %w", err)
				return
			}
			distilled := routeauthor.Distill(*tr, cand.ReachTokens, checkpointName, *captureSecs)

			reproducibility := "unproven"
			if *reruns > 0 {
				results := make([]routeauthor.RerunResult, 0, *reruns)
				for i := 0; i < *reruns; i++ {
					results = append(results, rerunCheckpoint(distilled, cp, dir, *appid, *process, *socketPath, *shotDir))
				}
				threshold, proven, reason := routeauthor.Calibrate(results, *rerunMargin)
				cp.Threshold = threshold
				if proven {
					reproducibility = "proven"
				}
				fmt.Printf("rigbench route nav: reproducibility calibration: %s\n", reason)
			}

			if err := routeauthor.EmitCandidate(routeauthor.EmitOptions{
				Dir:             dir,
				Game:            *appid,
				AppID:           *appid,
				Model:           *planModel,
				ProcessName:     *process,
				Route:           distilled,
				Checkpoint:      cp,
				Reproducibility: reproducibility,
				Verdict:         cand.Verdict.Class,
				Confidence:      cand.Verdict.Confidence,
				NeuronsUsed:     budget.Used(),
				CapturedAt:      time.Now().UTC().Format(time.RFC3339),
			}); err != nil {
				authorErr = fmt.Errorf("emitting candidate: %w", err)
				return
			}

			candDir = dir
			candVerdict = cand.Verdict.Class
			candReproducibility = reproducibility
			candNeurons = budget.Used()
		}
	} else {
		fmt.Println("rigbench route nav: G4 scene-hunting skipped (no --mangohud-log-dir)")
	}

	tr := &navloop.Transcript{}
	out, cand := runNavSession(*appid, *planModel, d, tr)

	// Print the outcome before attempting tr.Save so an operator keeps
	// visibility into what the session did even if the transcript write fails.
	reasonSuffix := ""
	if out.Reason != "" {
		reasonSuffix = fmt.Sprintf(" — %s", out.Reason)
	}
	fmt.Printf("rigbench route nav: outcome: %s (%s)%s\n", out.Status, out.SubGoal, reasonSuffix)
	fmt.Printf("rigbench route nav: neurons used: %d\n", budget.Used())

	sessionDir := filepath.Join(*outDir, fmt.Sprintf("%s-%d", *appid, time.Now().Unix()))
	transcriptPath := filepath.Join(sessionDir, "session-transcript.json")
	if err := tr.Save(transcriptPath); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench route nav: writing transcript:", err)
		return 1
	}

	// The G4 outcome, when the hunt ran, replaces out.SubGoal with "G4" (see
	// runNavSession) — that is exactly how the tail below tells "the hunt ran"
	// apart from "G1->G3 never reached G3" without a separate bool.
	huntRan := *mangohudLogDir != "" && out.SubGoal == "G4"
	accepted := huntRan && out.Status == "reached"
	if huntRan {
		rep := sceneReport{Game: *appid, Accepted: accepted, Candidate: cand, Outcome: out}
		reportPath := filepath.Join(sessionDir, "scene-candidate.json")
		if err := rep.Save(reportPath); err != nil {
			fmt.Fprintln(os.Stderr, "rigbench route nav: writing scene-candidate.json:", err)
			return 1
		}
		if cand != nil {
			fmt.Printf("rigbench route nav: G4 verdict: %s (%.2f): %v\n", cand.Verdict.Class, cand.Verdict.Confidence, cand.Verdict.Reasons)
		} else {
			fmt.Printf("rigbench route nav: G4: no scene candidate found (%s)\n", out.Reason)
		}
		fmt.Printf("rigbench route nav: scene-candidate report: %s\n", reportPath)
		if !accepted {
			return 1
		}

		// Slice-4 continuation: cand is guaranteed non-nil here (accepted
		// implies out.Status=="reached", and scenehunt.Hunt only returns
		// "reached" with a non-nil candidate — see its own doc), and
		// d.PostHunt (set alongside d.Hunt above) already ran the
		// author->distill->(rerun)->emit chain INSIDE the guard. Exit 0 for
		// any successfully emitted candidate, proven or unproven (an
		// unproven candidate is still a valid handoff to the human review
		// gate); non-zero only if authoring/emit itself failed.
		if authorErr != nil {
			fmt.Fprintln(os.Stderr, "rigbench route nav: authoring candidate:", authorErr)
			return 1
		}
		fmt.Printf("rigbench route nav: candidate dir: %s\n", candDir)
		fmt.Printf("rigbench route nav: verdict: %s (%.2f)\n", candVerdict, cand.Verdict.Confidence)
		fmt.Printf("rigbench route nav: reproducibility: %s\n", candReproducibility)
		fmt.Printf("rigbench route nav: neurons used: %d\n", candNeurons)
		return 0
	}

	if out.Status != "reached" {
		return 1
	}
	return 0
}

// runRoute sub-dispatches `rigbench route <subcommand>`. Slices 3-5 add more
// route subcommands alongside nav.
func runRoute(args []string) int {
	if len(args) > 0 && args[0] == "nav" {
		return runNav(args[1:])
	}
	if len(args) > 0 && args[0] == "review" {
		return runRouteReview(args[1:])
	}
	fmt.Fprintln(os.Stderr, "usage: rigbench route nav --appid ID --save-dir DIR [flags]")
	fmt.Fprintln(os.Stderr, "       rigbench route review --candidate DIR [flags]")
	return 2
}
