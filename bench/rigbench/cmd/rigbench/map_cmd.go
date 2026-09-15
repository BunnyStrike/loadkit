// This file backs `rigbench map`, the AI settings-menu mapper orchestration
// command. It composes internal/vision (screen read via Cloudflare Workers
// AI function-calling) and internal/capmap (verification-status trust
// vocabulary) into a walk over a game's settings pages: capture a
// screenshot, read every visible option, cross-check it against the game's
// own config, and escalate any honesty-critical option (frame generation,
// upscaling, vsync, resolution, frame-rate limit — see capmap.IsCritical)
// that the config could not confirm. Escalation differs by whether an
// operator is present: attended sessions get one batched inline confirm
// prompt per settings page (bounded by --confirm-timeout so a walk can
// never hang waiting on stdin); unattended sessions mark those settings
// needs_confirm instead of guessing, so a mapped capability is never
// silently wrong the way the frame-gen/upscaler incident was.
//
// runMapSession is the pure-ish core: everything it touches (screenshot
// capture, input send, the vision reader, the operator prompt, the clock) is
// a field on mapDeps, so the walk logic is unit-testable with fakes and
// carries no direct dependency on gamescopectl, the input-serve socket, or a
// real TTY. runMap is the CLI shell: it parses flags, builds the real
// mapDeps (gamescopectl capture reusing gamerun_cmd.go's mechanism, an
// input-serve socket client matching input_cmd.go, and a TTY-gated inline
// confirm prompt), runs the session, and writes the capabilities artifact
// plus a discovery.json sidecar.
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/capmap"
	"github.com/bunnystrike/rigbench/internal/settings"
	"github.com/bunnystrike/rigbench/internal/vision"
	"gopkg.in/yaml.v3"
)

// confirmFunc prompts an operator to resolve this page's critical
// non-confirmed settings in one batch and returns, per critical-setting
// index (an index into the `critical` slice it was given, not into the
// page's full setting list), the human-confirmed value. A missing index
// means the operator left that setting unresolved (needs_confirm). nil
// Confirm means unattended: every critical non-confirmed setting on every
// page becomes needs_confirm without ever prompting.
type confirmFunc func(page int, crops []string, critical []capmap.Setting) (confirmed map[int]string, err error)

// mapDeps is everything runMapSession needs, as small seams so the walk is
// testable without gamescopectl, an input-serve socket, or a real TTY.
type mapDeps struct {
	Capture   func(label string) (string, error) // screenshot this settings page; returns a path/token
	ReadImage func(path string) ([]byte, error)  // load Capture's result into image bytes for the reader; default os.ReadFile
	Send      func(steps string) error           // drive input (tab-advance between pages)
	Reader    *vision.Reader
	Budget    *vision.Budget
	Config    map[string]string // the game's own settings config, for cross-check
	FieldMap  map[string]string // display name -> config key, when they differ
	Confirm   confirmFunc       // nil = unattended
	Now       func() string     // captured_at / confirmed_at timestamps
	TabStep   string            // token(s) Send advances the next settings page/tab with; default "btn:rb"
	Reviewer  string            // recorded as confirmed_by on human confirms; default "operator"
}

// runMapSession walks up to `pages` settings pages: for each, Capture a
// screenshot, ReadSettings off it, Verify each read against Config, and
// escalate any critical setting Verify could not confirm. Between pages it
// Sends the tab-advance token(s) to move the game to the next settings
// screen. The walk stops early once a page contributes no settings not
// already seen (by name) on an earlier page — the mapper has looped back or
// run out of settings screens. Every page's neuron spend is added to
// Budget; a budget error stops the walk immediately and returns the partial
// map together with the error, so a caller can still inspect (and even
// persist) what was mapped before the cap was hit.
func runMapSession(appid, buildID, model string, pages int, d mapDeps) (capmap.GameCapabilities, error) {
	if d.TabStep == "" {
		d.TabStep = "btn:rb"
	}
	if d.Reviewer == "" {
		d.Reviewer = "operator"
	}
	if d.ReadImage == nil {
		d.ReadImage = os.ReadFile
	}
	g := capmap.GameCapabilities{AppID: appid, BuildID: buildID, Model: model, CapturedAt: d.Now()}
	seen := map[string]bool{}
	for page := 0; page < pages; page++ {
		shot, err := d.Capture(fmt.Sprintf("settings-%d", page))
		if err != nil {
			return g, fmt.Errorf("capture page %d: %w", page, err)
		}
		imgBytes, err := d.ReadImage(shot)
		if err != nil {
			return g, fmt.Errorf("read shot page %d: %w", page, err)
		}
		reads, neurons, err := d.Reader.ReadSettings(imgBytes)
		// Budget.Add is called from this single loop only, never
		// concurrently, so a plain running total is safe. It always
		// records spend (even on the call that trips the cap) before the
		// walk stops, so Budget.Used reflects what was actually spent.
		budgetErr := d.Budget.Add(neurons)
		if err != nil {
			return g, fmt.Errorf("read page %d: %w", page, err)
		}

		verified := capmap.Verify(reads, d.Config, d.FieldMap)

		// Escalate this page's critical non-confirmed reads before merging
		// into g.Settings, so the merged setting already carries its final
		// (possibly human_confirmed) status.
		var critIdx []int
		for i := range verified {
			if verified[i].Critical && verified[i].Status != capmap.StatusConfirmed {
				critIdx = append(critIdx, i)
			}
		}
		if len(critIdx) > 0 {
			escalate(page, shot, verified, critIdx, d)
		}

		// Append only genuinely new settings (dedup by name); a page that
		// adds nothing new means the walk has passed the last settings
		// screen (looped back to the first, or run off the end of the menu).
		added := 0
		for _, s := range verified {
			if seen[s.Name] {
				continue
			}
			seen[s.Name] = true
			g.Settings = append(g.Settings, s)
			added++
		}

		if budgetErr != nil {
			return g, budgetErr
		}
		if added == 0 {
			break
		}
		if err := d.Send(d.TabStep); err != nil {
			return g, fmt.Errorf("advance tab after page %d: %w", page, err)
		}
	}
	return g, nil
}

// escalate resolves one page's critical non-confirmed settings in place.
// Unattended (d.Confirm == nil), or any error/timeout from Confirm (an
// operator abort, a closed stdin, a blown deadline), marks every one of
// them needs_confirm — the walk must never hang waiting on an operator who
// is not there, and must never guess at a value it could not verify.
func escalate(page int, shot string, verified []capmap.Setting, critIdx []int, d mapDeps) {
	if d.Confirm == nil {
		for _, i := range critIdx {
			verified[i].Status = capmap.StatusNeedsConfirm
		}
		return
	}
	crit := make([]capmap.Setting, 0, len(critIdx))
	for _, i := range critIdx {
		crit = append(crit, verified[i])
	}
	confirmed, err := d.Confirm(page, []string{shot}, crit) // crops = whole page for slice 1
	if err != nil {
		for _, i := range critIdx {
			verified[i].Status = capmap.StatusNeedsConfirm
		}
		return
	}
	for j, i := range critIdx {
		if v, ok := confirmed[j]; ok {
			verified[i].Current = v
			verified[i].Status = capmap.StatusHumanConfirmed
			verified[i].ConfirmedBy = d.Reviewer
			verified[i].ConfirmedAt = d.Now()
		} else {
			verified[i].Status = capmap.StatusNeedsConfirm
		}
	}
}

// discoveryReport is the .discovery.json sidecar: a machine-readable summary
// of the mapping run (model, spend, per-setting confidence, trust) for
// tooling that wants the run's shape without parsing the YAML artifact.
type discoveryReport struct {
	AppID        string             `json:"appid"`
	BuildID      string             `json:"build_id"`
	Model        string             `json:"model"`
	CapturedAt   string             `json:"captured_at"`
	NeuronsUsed  int                `json:"neurons_used"`
	Trusted      bool               `json:"trusted"`
	SettingsRead int                `json:"settings_read"`
	NeedsConfirm int                `json:"needs_confirm"`
	Confidences  map[string]float64 `json:"confidences"`
}

func buildDiscoveryReport(g capmap.GameCapabilities, neuronsUsed int) discoveryReport {
	rep := discoveryReport{
		AppID:        g.AppID,
		BuildID:      g.BuildID,
		Model:        g.Model,
		CapturedAt:   g.CapturedAt,
		NeuronsUsed:  neuronsUsed,
		Trusted:      g.Trusted(),
		SettingsRead: len(g.Settings),
		Confidences:  make(map[string]float64, len(g.Settings)),
	}
	for _, s := range g.Settings {
		rep.Confidences[s.Name] = s.Confidence
		if s.Status == capmap.StatusNeedsConfirm {
			rep.NeedsConfirm++
		}
	}
	return rep
}

// runMap parses `rigbench map` flags, wires the real mapDeps (gamescopectl
// capture, the input-serve socket, a TTY-gated inline confirm), runs the
// session, and writes the capabilities artifact plus its discovery.json
// sidecar. `rigbench map review ...` sub-dispatches to runMapReview
// (Task 8 — its own review/promote-to-human_confirmed workflow over an
// already-written artifact).
func runMap(args []string) int {
	if len(args) > 0 && args[0] == "review" {
		return runMapReview(args[1:])
	}

	fs := flag.NewFlagSet("map", flag.ContinueOnError)
	appid := fs.String("appid", "", "Steam appid of the game being mapped (required)")
	buildID := fs.String("build-id", "", "build id of the game being mapped (required)")
	readModel := fs.String("read-model", "", "Workers AI model id for settings reads (required)")
	classifyModel := fs.String("model", "", "Workers AI model id for screen classification — reserved for the slice-2 nav/OBSERVE screen-classification guard; NOT used yet (reads use --read-model)")
	socketPath := fs.String("socket", defaultSocketPath, "unix domain socket of a running 'rigbench input serve'")
	tabAdvance := fs.String("tab-advance", "btn:rb", "input step(s) sent between settings pages")
	pages := fs.Int("pages", 8, "maximum settings pages to walk")
	configPath := fs.String("config", "", "path to the game's own settings config (Key=Value), for cross-check")
	fieldMapPath := fs.String("field-map", "", "path to a YAML display-name->config-key map")
	outDir := fs.String("out", "capabilities/", "directory to write the capabilities artifact + discovery.json into")
	neuronCap := fs.Int("neuron-cap", 5000, "per-session Workers AI neuron budget (<=0 = unlimited)")
	unattended := fs.Bool("unattended", false, "never prompt for critical-setting confirmation; mark needs_confirm instead")
	confirmTimeout := fs.Duration("confirm-timeout", 90*time.Second, "how long an inline confirm prompt waits for operator input before marking needs_confirm")
	fs.Usage = func() {
		fmt.Fprintf(os.Stderr, `usage: rigbench map --appid ID --build-id ID --read-model MODEL [flags]
       rigbench map review ... (see 'rigbench map review --help')

Walks a running game's settings pages, reads every visible graphics/display
option via Workers AI vision, cross-checks each against --config, and writes
a capabilities artifact (<out>/<appid>-<build-id>.yaml) plus a
<appid>-<build-id>.discovery.json summary. A critical setting (frame
generation, upscaling, vsync, resolution, frame-rate limit) the config could
not confirm is escalated: attended sessions get one batched inline confirm
per page (bounded by --confirm-timeout); --unattended (or no TTY) marks it
needs_confirm instead.

flags:
`)
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *appid == "" || *buildID == "" || *readModel == "" {
		fmt.Fprintln(os.Stderr, "rigbench map: --appid, --build-id and --read-model are required")
		fs.Usage()
		return 2
	}
	if *classifyModel == "" {
		*classifyModel = *readModel
	}

	accountID := os.Getenv("CLOUDFLARE_ACCOUNT_ID")
	apiToken := os.Getenv("CLOUDFLARE_API_TOKEN")
	if accountID == "" || apiToken == "" {
		fmt.Fprintln(os.Stderr, "rigbench map: CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must both be set")
		return 1
	}

	config := map[string]string{}
	if *configPath != "" {
		kv, err := settings.ReadKeyValue(*configPath)
		if err != nil {
			if os.IsNotExist(err) {
				fmt.Fprintf(os.Stderr, "rigbench map: note: --config %s not found; every setting will read as unverifiable\n", *configPath)
			} else {
				fmt.Fprintln(os.Stderr, "rigbench map: reading --config:", err)
				return 1
			}
		} else {
			config = kv
		}
	}

	var fieldMap map[string]string
	if *fieldMapPath != "" {
		raw, err := os.ReadFile(*fieldMapPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench map: reading --field-map:", err)
			return 1
		}
		if err := yaml.Unmarshal(raw, &fieldMap); err != nil {
			fmt.Fprintln(os.Stderr, "rigbench map: parsing --field-map:", err)
			return 1
		}
	}

	client := vision.NewClient(nil, accountID, apiToken)
	// ClassifyModel is plumbed here but Classify() is never called in this
	// walk (slice 1 assumes the operator has already parked the game on its
	// graphics settings screen); wiring the slice-2 nav/OBSERVE
	// screen-classification step lands later, not in this fix wave.
	reader := &vision.Reader{R: client, ClassifyModel: *classifyModel, ReadModel: *readModel}

	shotDir := "map-shots"
	confirm := buildConfirmFunc(*unattended, *confirmTimeout)

	d := mapDeps{
		Capture:  func(label string) (string, error) { return captureShot(shotDir, label) },
		Send:     func(steps string) error { return sendInputSteps(*socketPath, steps) },
		Reader:   reader,
		Budget:   vision.NewBudget(*neuronCap),
		Config:   config,
		FieldMap: fieldMap,
		Confirm:  confirm,
		Now:      func() string { return time.Now().UTC().Format(time.RFC3339) },
		TabStep:  *tabAdvance,
	}

	g, sessionErr := runMapSession(*appid, *buildID, *readModel, *pages, d)
	if sessionErr != nil {
		fmt.Fprintln(os.Stderr, "rigbench map: session ended early:", sessionErr)
	}

	if err := os.MkdirAll(*outDir, 0o755); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench map: creating --out:", err)
		return 1
	}
	base := fmt.Sprintf("%s-%s", *appid, *buildID)
	artifactPath := filepath.Join(*outDir, base+".yaml")
	if err := g.Save(artifactPath); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench map: writing capabilities artifact:", err)
		return 1
	}

	rep := buildDiscoveryReport(g, d.Budget.Used())
	discBytes, err := json.MarshalIndent(rep, "", "  ")
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench map: marshaling discovery.json:", err)
		return 1
	}
	discoveryPath := filepath.Join(*outDir, base+".discovery.json")
	if err := os.WriteFile(discoveryPath, discBytes, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench map: writing discovery.json:", err)
		return 1
	}

	fmt.Printf("rigbench map: %s wrote %d setting(s) to %s (%s), %d neuron(s) spent, trusted: %v\n",
		base, len(g.Settings), artifactPath, discoveryPath, d.Budget.Used(), g.Trusted())
	if sessionErr != nil {
		return 1
	}
	return 0
}

// captureShot takes a screenshot of the current display to shotDir via
// gamescopectl and returns its path. It mirrors the same
// gamescopectl-invocation-plus-settle-wait mechanism deviceDriver.Capture
// (gamerun_cmd.go) uses for dismiss-guard screenshots during a route — a
// deliberate small copy, not a shared implementation. gamerun_cmd.go keeps
// its own inline Capture/Shoot; extracting a single shared implementation is
// out of scope for this slice.
func captureShot(shotDir, label string) (string, error) {
	if err := os.MkdirAll(shotDir, 0o755); err != nil {
		return "", err
	}
	abs, err := filepath.Abs(filepath.Join(shotDir, fmt.Sprintf("%s-%d.png", label, time.Now().UnixMilli())))
	if err != nil {
		return "", err
	}
	cmd := exec.Command("gamescopectl", "screenshot", abs)
	cmd.Env = append(os.Environ(), "XDG_RUNTIME_DIR=/run/user/1000")
	if out, err := cmd.CombinedOutput(); err != nil {
		return "", fmt.Errorf("gamescopectl screenshot %s: %w (%s)", abs, err, strings.TrimSpace(string(out)))
	}
	// gamescopectl returns before the compositor finishes writing the PNG
	// (see waitForCompleteFile's doc in gamerun_cmd.go) - wait for it to
	// settle before handing the path back, or the reader may open a
	// half-written file.
	if err := waitForCompleteFile(abs, 10*time.Second); err != nil {
		return "", fmt.Errorf("gamescopectl screenshot %s: %w", abs, err)
	}
	return abs, nil
}

// sendInputSteps dials a running 'rigbench input serve' the same way
// input_cmd.go's client does and sends one line of step syntax, returning an
// error if the ack itself reports one. An empty steps string is refused
// outright rather than sent as a blank line — the nav loop's planner can
// propose a press action with an empty Token (see vision.Action), and
// silently sending nothing would look like a successful input to the caller.
func sendInputSteps(socketPath, steps string) error {
	if steps == "" {
		return fmt.Errorf("sendInputSteps: empty steps string")
	}
	conn, err := net.DialTimeout("unix", socketPath, dialTimeout)
	if err != nil {
		return fmt.Errorf("connect to %s: %w (is 'rigbench input serve' running?)", socketPath, err)
	}
	defer conn.Close()

	if _, err := fmt.Fprintln(conn, steps); err != nil {
		return fmt.Errorf("sending %q: %w", steps, err)
	}

	sc := bufio.NewScanner(conn)
	if !sc.Scan() {
		if err := sc.Err(); err != nil {
			return fmt.Errorf("reading ack: %w", err)
		}
		return fmt.Errorf("server closed the connection with no ack")
	}
	reply := sc.Text()
	if strings.HasPrefix(reply, "error:") {
		return fmt.Errorf("input cmd %s: %s", steps, reply)
	}
	return nil
}

// buildConfirmFunc returns the real, attended confirmFunc, or nil when
// unattended is set or stdin is not an interactive terminal (there being no
// TTY dep in this module's allowed dependency set, "interactive" is
// detected the same way many stdlib-only CLIs do: stat stdin and check it is
// a char device, which a redirected/piped stdin never is).
//
// Exactly one stdin-reading goroutine is started here, for the lifetime of
// the returned confirmFunc, feeding a single shared channel via
// startLineReader. Every page's prompt reads from that same channel through
// readLine, instead of each call spawning its own reader: a per-call reader
// left the previous, timed-out goroutine still blocked on Scan(), so a later
// page's reader raced it for the operator's next typed line (see the Task 7
// review finding this fixes).
// parseConfirmLine turns one operator-typed line (one '|'-separated field per
// critical setting, in order) into the confirmed-value map buildConfirmFunc's
// confirmFunc returns. Per-setting decisions reuse decideFromLine
// (map_review_cmd.go) so this attended path and the `map review` gate share
// the same safe posture: blank never promotes, reject is case-insensitive,
// and only an explicit "y"/"yes" or a real typed value confirms a setting. A
// setting whose field is missing (line has fewer fields than critical
// settings), blank, or unrecognized is simply left out of the returned map —
// escalate() (map_cmd.go) treats a missing index as needs_confirm, never as
// a guessed accept.
func parseConfirmLine(line string, critical []capmap.Setting) map[int]string {
	out := map[int]string{}
	fields := strings.Split(line, "|")
	for i, s := range critical {
		var field string
		if i < len(fields) {
			field = fields[i]
		}
		if d := decideFromLine(field, s.Current); d.Confirm {
			out[i] = d.Value
		}
	}
	return out
}

func buildConfirmFunc(unattended bool, timeout time.Duration) confirmFunc {
	if unattended || !stdinIsTerminal() {
		return nil
	}
	lines := startLineReader(os.Stdin)
	return func(page int, crops []string, critical []capmap.Setting) (map[int]string, error) {
		fmt.Printf("\n--- settings page %d: %d critical setting(s) need confirmation ---\n", page, len(critical))
		for _, shot := range crops {
			fmt.Printf("  evidence: %s\n", shot)
		}
		for i, s := range critical {
			fmt.Printf("  [%d] %s (read: %q) - y=accept read, r=reject/skip, or type a corrected value: ", i, s.Name, s.Current)
		}
		fmt.Printf("\nenter one line per setting above, in order, separated by '|' (blank = skip that setting; nothing is promoted on a fumble), within %s:\n", timeout)

		line, err := readLine(lines, timeout)
		if err != nil {
			return nil, err
		}
		return parseConfirmLine(line, critical), nil
	}
}

// startLineReader starts ONE long-lived goroutine that scans lines from r
// and sends each on the returned channel, closing it when r hits EOF or a
// scan error. Callers that need timeout-bounded reads (readLine) must share
// this single channel across every read rather than starting a new reader
// per read — a timed-out read otherwise leaves a stale goroutine blocked on
// r.Read/Scan that keeps consuming from r, racing any later reader for the
// next input.
func startLineReader(r io.Reader) <-chan string {
	lines := make(chan string, 1)
	go func() {
		defer close(lines)
		sc := bufio.NewScanner(r)
		for sc.Scan() {
			lines <- sc.Text()
		}
	}()
	return lines
}

// readLine waits for the next line on a channel produced by startLineReader,
// or reports a timeout. It never starts its own reader, so calling it
// repeatedly against the same channel (once per settings page, say) is safe:
// there is only ever the one goroutine startLineReader started competing for
// input, and each readLine call consumes the next line already queued or
// still to arrive on that shared channel — never a duplicate, independently
// raced read of the underlying source.
func readLine(lines <-chan string, timeout time.Duration) (string, error) {
	select {
	case line, ok := <-lines:
		if !ok {
			return "", fmt.Errorf("stdin closed")
		}
		return line, nil
	case <-time.After(timeout):
		return "", fmt.Errorf("confirm prompt timed out after %s", timeout)
	}
}

// stdinIsTerminal reports whether os.Stdin is an interactive character
// device (as opposed to a pipe, redirected file, or /dev/null) — this
// module's stdlib-only, no-third-party-dep way of detecting an attended
// session without importing golang.org/x/term.
func stdinIsTerminal() bool {
	fi, err := os.Stdin.Stat()
	if err != nil {
		return false
	}
	return fi.Mode()&os.ModeCharDevice != 0
}
