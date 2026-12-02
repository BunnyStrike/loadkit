package gamerun

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// This is the Go port of scripts/mangohud-capture.sh's awk slice. A fixed_route
// logs MangoHud for the WHOLE game session (autostart_log=1 — the toggle keybind
// does not reach MangoHud under Wayland, see the findings log), so the runner must carve
// out just the capture window it measured. The window is expressed in wall-clock
// time (the runner recorded when it started/ended the hold); MangoHud rows carry
// `elapsed` = ns since the log started, and the log's start wall-clock is encoded
// in its filename. windowNanos maps the two together; SliceMangoHudWindow keeps
// the header block verbatim (so the sliced file imports identically to a raw one)
// and only the data rows whose elapsed falls in range.

// logNameTS matches the trailing YYYY-MM-DD_HH-MM-SS that MangoHud stamps into
// its CSV filename (e.g. Spider-Man_2026-07-26_14-30-05.csv).
var logNameTS = regexp.MustCompile(`(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})`)

// ParseMangoHudLogStart extracts the log-start wall-clock from a MangoHud CSV
// filename. MangoHud names logs "<app>_YYYY-MM-DD_HH-MM-SS.csv"; the timestamp is
// the log's own start, so slicing keys off it rather than fragile external clock
// math. Parsed in the local timezone (the box's), matching `date -d` in the shell
// script this replaces. ok is false when the name carries no such timestamp.
func ParseMangoHudLogStart(name string) (time.Time, bool) {
	m := logNameTS.FindString(name)
	if m == "" {
		return time.Time{}, false
	}
	ts, err := time.ParseInLocation("2006-01-02_15-04-05", m, time.Local)
	if err != nil {
		return time.Time{}, false
	}
	return ts, true
}

// windowNanos converts a wall-clock capture window into an elapsed-ns range
// relative to logStart, trimmed by edgeTrim on each side to drop the ramp at the
// window boundaries (the same 2s trim the shell script applied). A capture that
// began before the log did clamps the start to 0 rather than going negative.
func windowNanos(logStart, capStart, capEnd time.Time, edgeTrim time.Duration) (startNs, endNs int64) {
	startNs = capStart.Add(edgeTrim).Sub(logStart).Nanoseconds()
	if startNs < 0 {
		startNs = 0
	}
	endNs = capEnd.Add(-edgeTrim).Sub(logStart).Nanoseconds()
	return startNs, endNs
}

// SliceMangoHudWindow copies the MangoHud CSV from r to w, keeping the preamble
// and column-header block verbatim and only the data rows whose `elapsed` column
// (found BY NAME, per the standing no-fixed-offset rule) is within [startNs,
// endNs] inclusive. It returns the number of data rows kept. A CSV with no
// recognizable "frametime" header row is an error — better to fail than to emit
// a slice that silently dropped the whole measurement.
func SliceMangoHudWindow(r io.Reader, w io.Writer, startNs, endNs int64) (frames int, err error) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 8*1024*1024) // frame rows are short, but logs are long
	bw := bufio.NewWriter(w)

	elapsedCol := -1
	pastHeader := false
	for sc.Scan() {
		line := sc.Text()
		fields := strings.Split(line, ",")
		if !pastHeader {
			// Everything up to and including the header row is preamble: emit
			// verbatim. The header is the row that names the frametime column.
			if idx, ok := headerElapsedIndex(fields); ok {
				elapsedCol = idx
				pastHeader = true
			}
			if _, err := fmt.Fprintln(bw, line); err != nil {
				return frames, err
			}
			continue
		}
		if elapsedCol >= len(fields) {
			continue // trailing partial row from a killed capture
		}
		el, perr := strconv.ParseFloat(strings.TrimSpace(fields[elapsedCol]), 64)
		if perr != nil {
			continue // non-numeric elapsed = not a real frame row; skip
		}
		eln := int64(el)
		if eln >= startNs && eln <= endNs {
			if _, err := fmt.Fprintln(bw, line); err != nil {
				return frames, err
			}
			frames++
		}
	}
	if err := sc.Err(); err != nil {
		return frames, err
	}
	if !pastHeader {
		return 0, fmt.Errorf("mangohud slice: no header row (no 'frametime' column found); not a MangoHud CSV")
	}
	return frames, bw.Flush()
}

// headerElapsedIndex reports whether fields is the MangoHud column-header row —
// the one naming the "frametime" column — and if so, the index of its "elapsed"
// column. A header row that names frametime but not elapsed is a malformed layout
// we cannot slice, so it is treated as "not the header" and the scan keeps
// looking (ultimately erroring if none qualifies), never silently mis-slicing.
func headerElapsedIndex(fields []string) (int, bool) {
	hasFrametime := false
	elapsed := -1
	for i, f := range fields {
		switch strings.ToLower(strings.TrimSpace(f)) {
		case "frametime":
			hasFrametime = true
		case "elapsed":
			elapsed = i
		}
	}
	if hasFrametime && elapsed >= 0 {
		return elapsed, true
	}
	return -1, false
}

// SliceMangoHudFile slices rawPath's capture window into outPath. logStart is
// taken from rawPath's filename; capStart/capEnd are the wall-clock window the
// runner measured. edgeTrim (e.g. 2s) drops the ramp at each boundary. It errors
// if the filename carries no parseable log-start timestamp — without it the
// elapsed→wall-clock mapping is undefined and any slice would be guesswork.
func SliceMangoHudFile(rawPath, outPath string, capStart, capEnd time.Time, edgeTrim time.Duration) (frames int, err error) {
	logStart, ok := ParseMangoHudLogStart(rawPath)
	if !ok {
		return 0, fmt.Errorf("mangohud slice: cannot parse log-start timestamp from %q; import the raw log by hand", rawPath)
	}
	startNs, endNs := windowNanos(logStart, capStart, capEnd, edgeTrim)

	in, err := os.Open(rawPath)
	if err != nil {
		return 0, err
	}
	defer in.Close()
	out, err := os.Create(outPath)
	if err != nil {
		return 0, err
	}
	frames, err = SliceMangoHudWindow(in, out, startNs, endNs)
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	return frames, err
}
