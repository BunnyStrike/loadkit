package limiters

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, p, s string) {
	t.Helper()
	if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestDXVKOverrideCreatesTheTwoKeysWhenAbsent(t *testing.T) {
	dir := t.TempDir()
	o, err := DXVKOverride(dir)
	if err != nil {
		t.Fatal(err)
	}
	if o.Path != filepath.Join(dir, "dxvk.conf") || o.Label != "dxvk: syncInterval" {
		t.Fatalf("unexpected override %+v", o)
	}
	got := string(o.Content)
	if !strings.Contains(got, "dxgi.syncInterval = 0\n") || !strings.Contains(got, "d3d11.syncInterval = 0\n") {
		t.Fatalf("missing keys: %q", got)
	}
}

func TestDXVKOverrideKeepsAPlayersOtherSettings(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "dxvk.conf"), "dxgi.maxFrameRate = 30\ndxgi.syncInterval = 1\n")
	o, err := DXVKOverride(dir)
	if err != nil {
		t.Fatal(err)
	}
	got := string(o.Content)
	if !strings.Contains(got, "dxgi.maxFrameRate = 30") {
		t.Fatalf("dropped a player's setting: %q", got)
	}
	if strings.Contains(got, "dxgi.syncInterval = 1") || strings.Count(got, "dxgi.syncInterval") != 1 {
		t.Fatalf("syncInterval not replaced exactly once: %q", got)
	}
}

func TestApplyThenRestoreDeletesAFileThatDidNotExist(t *testing.T) {
	dir := t.TempDir()
	j := filepath.Join(dir, "limiters-journal.json")
	p := filepath.Join(dir, "dxvk.conf")
	if err := Apply(j, "run-1", []Override{{Label: "dxvk: syncInterval", Path: p, Content: []byte("x = 0\n")}}); err != nil {
		t.Fatal(err)
	}
	if read(t, p) != "x = 0\n" {
		t.Fatal("override not written")
	}
	out, err := Restore(j)
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != 1 || out[0].Status != "restored" {
		t.Fatalf("unexpected outcome %+v", out)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatal("file that did not exist before the run is still there")
	}
	if _, err := os.Stat(j); !os.IsNotExist(err) {
		t.Fatal("journal not cleared after a clean restore")
	}
}

func TestRestorePutsBackTheOriginalBytesExactly(t *testing.T) {
	dir := t.TempDir()
	j := filepath.Join(dir, "limiters-journal.json")
	p := filepath.Join(dir, "dxvk.conf")
	write(t, p, "original\r\nbytes")
	if err := Apply(j, "run-1", []Override{{Label: "l", Path: p, Content: []byte("override")}}); err != nil {
		t.Fatal(err)
	}
	if _, err := Restore(j); err != nil {
		t.Fatal(err)
	}
	if read(t, p) != "original\r\nbytes" {
		t.Fatalf("not byte-exact: %q", read(t, p))
	}
}

func TestRestoreLeavesAFileChangedSinceTheRun(t *testing.T) {
	dir := t.TempDir()
	j := filepath.Join(dir, "limiters-journal.json")
	p := filepath.Join(dir, "dxvk.conf")
	if err := Apply(j, "run-1", []Override{{Label: "l", Path: p, Content: []byte("override")}}); err != nil {
		t.Fatal(err)
	}
	write(t, p, "player edited this")
	out, err := Restore(j)
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != 1 || out[0].Status != "skipped" {
		t.Fatalf("unexpected outcome %+v", out)
	}
	if read(t, p) != "player edited this" {
		t.Fatal("overwrote a file changed since the run")
	}
}

func TestRestoreWithNoJournalIsANoOp(t *testing.T) {
	out, err := Restore(filepath.Join(t.TempDir(), "limiters-journal.json"))
	if err != nil || out != nil {
		t.Fatalf("want nil, nil; got %+v, %v", out, err)
	}
}

// A crash after the journal but before the override leaves the original untouched; restore must
// see "current bytes = original, not ours" and leave them (skipped), never delete them.
func TestRestoreAfterACrashBeforeTheWrite(t *testing.T) {
	dir := t.TempDir()
	j := filepath.Join(dir, "limiters-journal.json")
	p := filepath.Join(dir, "dxvk.conf")
	write(t, p, "original")
	if err := writeJournal(j, Journal{RunID: "run-1", Entries: []Entry{entryFor(p, []byte("original"), true, []byte("override"))}}); err != nil {
		t.Fatal(err)
	}
	out, _ := Restore(j)
	if len(out) != 1 || out[0].Status != "skipped" || read(t, p) != "original" {
		t.Fatalf("unexpected: %+v %q", out, read(t, p))
	}
}

func TestJournalPathSitsNextToTheStore(t *testing.T) {
	if got := JournalPath("/a/b/index.sqlite"); got != "/a/b/limiters-journal.json" {
		t.Fatal(got)
	}
}

// A file that is gone when its original was also absent is already in the goal state: that is
// "restored", not "skipped" (skipped means "the player changed it; left as is").
func TestRestoreOfAMissingFileWhoseOriginalWasAbsentIsRestored(t *testing.T) {
	dir := t.TempDir()
	j := filepath.Join(dir, "limiters-journal.json")
	p := filepath.Join(dir, "dxvk.conf")
	if err := Apply(j, "run-1", []Override{{Label: "l", Path: p, Content: []byte("override")}}); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(p); err != nil {
		t.Fatal(err)
	}
	out, err := Restore(j)
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != 1 || out[0].Status != "restored" {
		t.Fatalf("want restored, got %+v", out)
	}
	if _, err := os.Stat(j); !os.IsNotExist(err) {
		t.Fatal("journal not cleared")
	}
}

// A restore whose write fails reports "failed" and KEEPS the journal, so a later restore can retry.
func TestRestoreWhoseWriteFailsKeepsTheJournal(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores file permissions")
	}
	dir := t.TempDir()
	j := filepath.Join(dir, "limiters-journal.json")
	p := filepath.Join(dir, "dxvk.conf")
	write(t, p, "original")
	if err := Apply(j, "run-1", []Override{{Label: "l", Path: p, Content: []byte("override")}}); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(p, 0o444); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(p, 0o644) })
	out, err := Restore(j)
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != 1 || out[0].Status != "failed" || out[0].Err == "" {
		t.Fatalf("want one failed outcome with an error, got %+v", out)
	}
	if _, err := os.Stat(j); err != nil {
		t.Fatalf("journal must be kept after a failed restore: %v", err)
	}
	if read(t, p) != "override" {
		t.Fatalf("unexpected content %q", read(t, p))
	}
}

// An unreadable journal can't be restored from; the error must name it and say how to recover.
func TestRestoreOfACorruptJournalNamesItAndHowToRecover(t *testing.T) {
	dir := t.TempDir()
	j := filepath.Join(dir, "limiters-journal.json")
	write(t, j, "{not json")
	_, err := Restore(j)
	if err == nil {
		t.Fatal("want an error for a corrupt journal")
	}
	for _, want := range []string{j, "--discard"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("error %q does not mention %q", err, want)
		}
	}
	if _, serr := os.Stat(j); serr != nil {
		t.Fatal("a corrupt journal must be kept until discarded by hand")
	}
}

func TestDiscardRemovesTheJournalWithoutRestoring(t *testing.T) {
	dir := t.TempDir()
	j := filepath.Join(dir, "limiters-journal.json")
	p := filepath.Join(dir, "dxvk.conf")
	if err := Apply(j, "run-1", []Override{{Label: "l", Path: p, Content: []byte("override")}}); err != nil {
		t.Fatal(err)
	}
	listed, err := Discard(j)
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 1 || listed[0] != p {
		t.Fatalf("want the journal's one path listed, got %v", listed)
	}
	if _, err := os.Stat(j); !os.IsNotExist(err) {
		t.Fatal("journal not removed")
	}
	if read(t, p) != "override" {
		t.Fatal("discard must not restore")
	}
}
