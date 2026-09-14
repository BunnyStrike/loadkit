package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/bunnystrike/rigbench/internal/soak"
)

// runSoak dispatches `rigbench soak [mark|annotate]`.
func runSoak(args []string) int {
	if len(args) > 0 {
		switch args[0] {
		case "mark":
			return runSoakMark(args[1:])
		case "annotate":
			return runSoakAnnotate(args[1:])
		}
	}
	return runSoakSession(args)
}

func runSoakSession(args []string) int {
	fs := flag.NewFlagSet("soak", flag.ContinueOnError)
	out := fs.String("out", "", "timeline CSV to write (default soak-<UTC stamp>.csv)")
	interval := fs.Duration("interval", time.Second, "sample interval")
	duration := fs.Duration("duration", 0, "stop after this long (0 = until Ctrl-C / SIGTERM)")
	marks := fs.String("marks", "", "marks file polled for live annotations (default <out>.marks; see 'rigbench soak mark')")
	wallURL := fs.String("wall-url", os.Getenv("RIGBENCH_WALL_METER_URL"), "wall meter status URL (Shelly RPC) for whole-machine power")
	noiseCmd := fs.String("noise-cmd", "", "shell command printing one sound level in dBA per call (a phone SPL app's endpoint, a USB meter's CLI); empty = no noise column")
	sysroot := fs.String("sysroot", "/", "filesystem root for hwmon discovery (a fixture dir for tests)")
	resume := fs.Bool("resume", false, "append to an existing --out instead of starting a new timeline")
	quiet := fs.Bool("quiet", false, "no per-minute progress line on stderr")
	fs.Usage = func() {
		fmt.Fprint(os.Stderr, `usage: rigbench soak [--out soak.csv] [--interval 1s] [--duration 8h] [--marks soak.marks] [flags]
       rigbench soak mark --marks soak.marks "<text>"
       rigbench soak annotate --csv soak.csv --at <RFC3339 | elapsed seconds> --event "<text>"

Logs GPU power/temp/clock/busy, CPU temp, fan speeds, wall power and (given
--noise-cmd) noise on a continuous wall-clock timeline, independent of any
benchmark run, for as long as you like. Every row is flushed to disk. Absent
channels are EMPTY cells, never 0. Annotate a moment ("fan audible from the
couch") live from another shell with 'soak mark', or afterwards with
'soak annotate' - either way it lands in the CSV's event column.

flags:
`)
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *out == "" {
		*out = "soak-" + time.Now().UTC().Format("20060102T150405Z") + ".csv"
	}
	if *marks == "" {
		*marks = *out + ".marks"
	}
	prov := detectProvenance(*sysroot, "")
	srcs := telemetrySources(prov, *wallURL)
	var noise soak.NoiseProbe
	if *noiseCmd != "" {
		noise = soak.CommandNoise{Command: *noiseCmd}
	}
	if len(srcs) == 0 && noise == nil {
		fmt.Fprintf(os.Stderr, "rigbench soak: no hwmon telemetry under %s and no --noise-cmd; nothing to log\n", *sysroot)
		return 1
	}
	fmt.Fprintf(os.Stderr, "rigbench soak: sources=%s interval=%s out=%s marks=%s (Ctrl-C to stop; the file is complete up to the last row)\n",
		sourceNames(srcs), *interval, *out, *marks)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	var lastProgress time.Time
	rows, err := soak.Run(ctx, soak.Options{
		Out: *out, Interval: *interval, Duration: *duration, Sources: srcs, Noise: noise, Marks: *marks, Resume: *resume,
		OnRow: func(r soak.Row) {
			if *quiet || time.Since(lastProgress) < time.Minute {
				return
			}
			lastProgress = time.Now()
			fmt.Fprintf(os.Stderr, "soak t+%s  %s\n", r.Elapsed.Truncate(time.Second), progressLine(r))
		},
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench soak:", err)
		return 1
	}
	fmt.Fprintf(os.Stderr, "rigbench soak: %d row(s) written to %s\n", rows, *out)
	return 0
}

func progressLine(r soak.Row) string {
	f := r.Fields()
	parts := []string{}
	add := func(i int, label string) {
		if f[i] != "" {
			parts = append(parts, label+"="+f[i])
		}
	}
	add(2, "gpu_w")
	add(3, "gpu_c")
	add(4, "gpu_mhz")
	add(6, "cpu_c")
	add(7, "fan_rpm")
	add(9, "wall_w")
	add(10, "dba")
	if r.Event != "" {
		parts = append(parts, "event="+r.Event)
	}
	out := ""
	for i, p := range parts {
		if i > 0 {
			out += " "
		}
		out += p
	}
	return out
}

func runSoakMark(args []string) int {
	fs := flag.NewFlagSet("soak mark", flag.ContinueOnError)
	marks := fs.String("marks", "", "marks file the running soak polls (required; the soak prints its path at start)")
	at := fs.String("at", "", "RFC3339 time of the event (default now)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	text := ""
	for i, a := range fs.Args() {
		if i > 0 {
			text += " "
		}
		text += a
	}
	if *marks == "" || text == "" {
		fmt.Fprintln(os.Stderr, `usage: rigbench soak mark --marks <file> "<text>"`)
		return 2
	}
	when := time.Now()
	if *at != "" {
		t, err := time.Parse(time.RFC3339, *at)
		if err != nil {
			fmt.Fprintf(os.Stderr, "rigbench soak mark: --at %q is not RFC3339\n", *at)
			return 2
		}
		when = t
	}
	if err := soak.AppendMark(*marks, when, text); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench soak mark:", err)
		return 1
	}
	fmt.Printf("marked %s: %s\n", when.UTC().Format(time.RFC3339), text)
	return 0
}

func runSoakAnnotate(args []string) int {
	fs := flag.NewFlagSet("soak annotate", flag.ContinueOnError)
	csvPath := fs.String("csv", "", "timeline CSV to annotate (required)")
	at := fs.String("at", "", "RFC3339 time, or elapsed seconds since the first row (required)")
	event := fs.String("event", "", "annotation text (required)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *csvPath == "" || *at == "" || *event == "" {
		fmt.Fprintln(os.Stderr, `usage: rigbench soak annotate --csv <file> --at <RFC3339|elapsed-s> --event "<text>"`)
		return 2
	}
	when, err := time.Parse(time.RFC3339, *at)
	if err != nil {
		// elapsed seconds relative to the first row
		secs, perr := soak.ParseElapsed(*at)
		if perr != nil {
			fmt.Fprintf(os.Stderr, "rigbench soak annotate: --at %q is neither RFC3339 nor a number of seconds\n", *at)
			return 2
		}
		f, ferr := os.Open(*csvPath)
		if ferr != nil {
			fmt.Fprintln(os.Stderr, "rigbench soak annotate:", ferr)
			return 1
		}
		_, rows, rerr := soak.ReadTimeline(f)
		f.Close()
		if rerr != nil || len(rows) == 0 {
			fmt.Fprintln(os.Stderr, "rigbench soak annotate: timeline has no rows")
			return 1
		}
		first, perr2 := soak.ParseAt(rows[0][0])
		if perr2 != nil {
			fmt.Fprintln(os.Stderr, "rigbench soak annotate: first row has no parseable time")
			return 1
		}
		when = first.Add(time.Duration(secs * float64(time.Second)))
	}
	idx, err := soak.Annotate(*csvPath, when, *event)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench soak annotate:", err)
		return 1
	}
	fmt.Printf("annotated row %d (at %s): %s\n", idx, when.UTC().Format(time.RFC3339), *event)
	return 0
}
