package gamerun

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// DirectResult is the outcome of one direct-exec launch (spec 2026-09-22 §7.1).
type DirectResult struct {
	ExitCode int
	Stderr   string // the reason line - see reasonLine
	TimedOut bool
}

// DirectRunner starts a native benchmark binary in dir and waits for it to
// exit, killing it at the deadline. Injected in tests.
type DirectRunner func(path string, args []string, dir string, timeout time.Duration) (DirectResult, error)

// RunDirect is the production DirectRunner. err is non-nil only when the
// process could not be started; a non-zero exit or a timeout is a DirectResult.
func RunDirect(path string, args []string, dir string, timeout time.Duration) (DirectResult, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Dir = dir
	cmd.Stdout = io.Discard
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	cmd.WaitDelay = 5 * time.Second
	err := cmd.Run()
	res := DirectResult{Stderr: reasonLine(stderr.String())}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		res.TimedOut, res.ExitCode = true, -1
		return res, nil
	}
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		res.ExitCode = ee.ExitCode()
		return res, nil
	}
	return res, err
}

// reasonLine picks the line a superbench-contract binary prints on failure
// ("superbench: <reason>", superbench/CONTRACT.md). The engine may print its
// own shutdown noise after it (Godot reports leaked RIDs at exit), so the LAST
// contract line wins over the last line overall; with no contract line, the
// last non-empty line is the best evidence available.
func reasonLine(stderr string) string {
	var last, contract string
	for _, l := range strings.Split(stderr, "\n") {
		l = strings.TrimSpace(l)
		if l == "" {
			continue
		}
		last = l
		if strings.HasPrefix(l, "superbench: ") {
			contract = l
		}
	}
	if contract != "" {
		return contract
	}
	return last
}

// runDirectPass launches the native binary once and returns its fresh result
// file. It emits the same status events as the Steam path (launch,
// capture_window) so a progress UI cannot tell the two apart. The result must
// be a file that did not exist before the launch - exactly one (the contract).
func runDirectPass(p StandalonePlan, o StandaloneOptions) (string, error) {
	run := o.Direct
	if run == nil {
		run = RunDirect
	}
	before, err := resultSnapshot(p.InstallDir, p.Platform.ResultGlob)
	if err != nil {
		return "", fmt.Errorf("result: %w", err)
	}
	o.Status.Emit("launch", p.Game.ID)
	o.Status.Emit("capture_window", "")
	res, err := run(p.ExecPath, p.Game.LaunchArgs, p.InstallDir, o.BenchTimeout)
	if err != nil {
		return "", fmt.Errorf("launch: %w", err)
	}
	if res.TimedOut {
		return "", fmt.Errorf("timed out after %s; process killed", o.BenchTimeout)
	}
	if res.ExitCode != 0 {
		return "", fmt.Errorf("exit %d: %s", res.ExitCode, res.Stderr)
	}
	return newResultFile(p.InstallDir, p.Platform.ResultGlob, before)
}

func resultSnapshot(dir, glob string) (map[string]bool, error) {
	matches, err := filepath.Glob(filepath.Join(dir, glob))
	if err != nil {
		return nil, err
	}
	seen := make(map[string]bool, len(matches))
	for _, m := range matches {
		seen[m] = true
	}
	return seen, nil
}

func newResultFile(dir, glob string, before map[string]bool) (string, error) {
	matches, err := filepath.Glob(filepath.Join(dir, glob))
	if err != nil {
		return "", fmt.Errorf("result: %w", err)
	}
	var fresh []string
	for _, m := range matches {
		if !before[m] {
			fresh = append(fresh, m)
		}
	}
	switch len(fresh) {
	case 1:
		return fresh[0], nil
	case 0:
		return "", fmt.Errorf("result: exited 0 but wrote no new result matching %q in %s", glob, dir)
	default:
		return "", fmt.Errorf("result: exited 0 but wrote %d new results matching %q (contract: exactly one)", len(fresh), glob)
	}
}
