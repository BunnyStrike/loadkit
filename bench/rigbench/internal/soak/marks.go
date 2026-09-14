package soak

import (
	"bufio"
	"fmt"
	"os"
	"strings"
	"time"
)

// Mark is an operator annotation at a wall-clock instant.
type Mark struct {
	At   time.Time
	Text string
}

// AppendMark adds a mark to the marks file: one line, "<RFC3339Nano>\t<text>".
// `rigbench soak mark` calls this from a second shell while the soak runs;
// the running loop picks it up on its next tick.
func AppendMark(path string, at time.Time, text string) error {
	text = strings.ReplaceAll(strings.TrimSpace(text), "\n", " ")
	if text == "" {
		return fmt.Errorf("soak: a mark needs text")
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = fmt.Fprintf(f, "%s\t%s\n", at.UTC().Format(time.RFC3339Nano), text)
	return err
}

// ReadMarks parses the marks file. A missing file is no marks. Malformed
// lines are skipped rather than aborting a multi-hour session.
func ReadMarks(path string) ([]Mark, error) {
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	defer f.Close()
	var out []Mark
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		ts, text, ok := strings.Cut(sc.Text(), "\t")
		if !ok {
			continue
		}
		at, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(ts))
		if err != nil {
			continue
		}
		out = append(out, Mark{At: at, Text: strings.TrimSpace(text)})
	}
	return out, sc.Err()
}

// pendingMarks tracks which marks the loop has already folded into a row.
type pendingMarks struct {
	path string
	seen int
}

// take returns marks not yet consumed whose time is at or before now.
func (p *pendingMarks) take(now time.Time) ([]Mark, error) {
	if p.path == "" {
		return nil, nil
	}
	all, err := ReadMarks(p.path)
	if err != nil {
		return nil, err
	}
	if len(all) <= p.seen {
		return nil, nil
	}
	var due []Mark
	for _, m := range all[p.seen:] {
		if m.At.After(now) {
			break
		}
		due = append(due, m)
	}
	p.seen += len(due)
	return due, nil
}

// JoinEvents merges several annotations into one event cell.
func JoinEvents(texts ...string) string {
	var parts []string
	for _, t := range texts {
		if t = strings.TrimSpace(t); t != "" {
			parts = append(parts, t)
		}
	}
	return strings.Join(parts, " | ")
}
