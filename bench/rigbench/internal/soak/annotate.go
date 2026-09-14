package soak

import (
	"encoding/csv"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// Annotate writes an event onto an existing timeline after the fact: the
// first row at or after `at` gets the text (joined with anything already
// there). If every row precedes `at`, the LAST row takes it - a note about
// "the end" still belongs to the session. The file is rewritten via
// temp+rename so a failure leaves the original untouched.
func Annotate(path string, at time.Time, event string) (rowIndex int, err error) {
	f, err := os.Open(path)
	if err != nil {
		return -1, err
	}
	header, rows, err := ReadTimeline(f)
	f.Close()
	if err != nil {
		return -1, err
	}
	atCol, evCol := -1, -1
	for i, h := range header {
		switch h {
		case "at":
			atCol = i
		case "event":
			evCol = i
		}
	}
	if atCol < 0 || evCol < 0 {
		return -1, fmt.Errorf("soak: %s is not a soak timeline (no at/event columns)", path)
	}
	if len(rows) == 0 {
		return -1, fmt.Errorf("soak: %s has no rows to annotate", path)
	}
	target := -1
	for i, r := range rows {
		if atCol >= len(r) {
			continue
		}
		t, perr := ParseAt(r[atCol])
		if perr != nil {
			continue
		}
		if !t.Before(at) {
			target = i
			break
		}
	}
	if target < 0 {
		target = len(rows) - 1
	}
	for len(rows[target]) <= evCol {
		rows[target] = append(rows[target], "")
	}
	rows[target][evCol] = JoinEvents(rows[target][evCol], event)

	tmp, err := os.CreateTemp(filepath.Dir(path), ".soak-*")
	if err != nil {
		return -1, err
	}
	name := tmp.Name()
	cw := csv.NewWriter(tmp)
	if err := cw.Write(header); err != nil {
		tmp.Close()
		os.Remove(name)
		return -1, err
	}
	for _, r := range rows {
		if err := cw.Write(r); err != nil {
			tmp.Close()
			os.Remove(name)
			return -1, err
		}
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		tmp.Close()
		os.Remove(name)
		return -1, err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return -1, err
	}
	if err := os.Rename(name, path); err != nil {
		os.Remove(name)
		return -1, err
	}
	return target, nil
}
