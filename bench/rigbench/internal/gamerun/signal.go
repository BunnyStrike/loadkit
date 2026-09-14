package gamerun

import (
	"fmt"
	"os"
	"os/signal"
	"syscall"
)

// OnTerminate writes a terminal status and runs a cleanup function when the
// process is signalled, then exits non-zero.
//
// Go does NOT run deferred functions when a process is killed by a signal, so
// every `defer sw.Finish(...)` in the command layer is silently skipped on
// SIGTERM. That was observed on 2026-08-03: a `systemctl --user stop` of a
// benchmark run left the status file non-terminal AND left the game process
// orphaned and still running, which then blocked the next run.
//
// Both consequences matter. A non-terminal file is indistinguishable to a
// reattaching client from a run still in progress - the exact ambiguity the
// status contract exists to remove - and an orphaned game makes every
// subsequent launch a no-op against an already-running process.
//
// cleanup is best-effort and runs BEFORE the terminal write, so that by the
// time a client sees a terminal state the machine is actually quiescent. It
// must not block indefinitely; a signalled process is expected to die promptly.
//
// The returned stop function unregisters the handler, for callers that finish
// normally. A nil sw is fine - Emit/Finish are nil-safe.
func OnTerminate(sw *StatusWriter, cleanup func()) (stop func()) {
	ch := make(chan os.Signal, 1)
	signal.Notify(ch, syscall.SIGTERM, syscall.SIGINT)
	done := make(chan struct{})

	go func() {
		select {
		case sig := <-ch:
			fmt.Fprintf(os.Stderr, "rigbench: %s received - stopping the game and recording the run as terminated\n", sig)
			if cleanup != nil {
				cleanup()
			}
			_ = sw.Finish(false, fmt.Sprintf("run terminated by %s", sig))
			// Exit non-zero: a signalled run did not produce what it was asked
			// for, and callers branch on the exit code.
			os.Exit(130)
		case <-done:
			signal.Stop(ch)
		}
	}()

	return func() { close(done) }
}
