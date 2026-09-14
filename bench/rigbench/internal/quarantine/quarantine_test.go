package quarantine

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

const hashA = "5c80c4969b8f916bb40f85f182c075911f18ad8e2ab18caa97a14f0072cbf73f"
const hashB = "2572239bc4c7b5cf3e574ed92c12064e231eef3f0b9934b8b1e1adf7e992bd03"

func writeEntry(t *testing.T, dir, name, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func validBody(hash string) string {
	return "hash: " + hash + "\n" +
		"reason: \"2026-08-05 box collision: two sessions ran the same game concurrently\"\n" +
		"recorded: \"2026-08-05\"\n" +
		"by: \"operator-console session\"\n"
}

func TestLoadReadsEntriesAndExcludesByHash(t *testing.T) {
	dir := t.TempDir()
	writeEntry(t, dir, hashA+".yaml", validBody(hashA))
	writeEntry(t, dir, hashB+".yaml", validBody(hashB))

	s, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if s.Len() != 2 {
		t.Fatalf("Len = %d, want 2", s.Len())
	}
	e, ok := s.Excluded(hashA)
	if !ok {
		t.Fatal("hashA should be excluded")
	}
	if e.Source != "local" {
		t.Errorf("Source = %q, want %q", e.Source, "local")
	}
	if !strings.Contains(e.Reason, "box collision") {
		t.Errorf("Reason = %q, want it to carry the operator's text", e.Reason)
	}
	if _, ok := s.Excluded("0000000000000000000000000000000000000000000000000000000000000000"); ok {
		t.Error("an unlisted hash must not be excluded")
	}
}

// Two operators adding entries independently must both load. This is the
// property that justifies one-file-per-entry over a single shared list.
func TestLoadAcceptsIndependentlyAddedEntries(t *testing.T) {
	dir := t.TempDir()
	writeEntry(t, dir, hashA+".yaml", validBody(hashA))
	s1, err := Load(dir)
	if err != nil || s1.Len() != 1 {
		t.Fatalf("first load: %v len=%d", err, s1.Len())
	}
	writeEntry(t, dir, hashB+".yaml", validBody(hashB))
	s2, err := Load(dir)
	if err != nil || s2.Len() != 2 {
		t.Fatalf("second load: %v len=%d", err, s2.Len())
	}
}

func TestZeroSetExcludesNothing(t *testing.T) {
	var s Set
	if _, ok := s.Excluded(hashA); ok {
		t.Error("the zero Set must exclude nothing")
	}
	if s.Len() != 0 {
		t.Errorf("Len = %d, want 0", s.Len())
	}
}

func TestLoadMissingDirIsEmptyNotAnError(t *testing.T) {
	s, err := Load(filepath.Join(t.TempDir(), "does-not-exist"))
	if err != nil {
		t.Fatalf("a missing quarantine dir must not be an error, got %v", err)
	}
	if s.Len() != 0 {
		t.Errorf("Len = %d, want 0", s.Len())
	}
}

// Every malformed entry REFUSES rather than being skipped: a skipped entry
// means a contaminated bundle silently scores, which is the exact failure
// this package exists to prevent.
func TestLoadRefusesMalformedEntries(t *testing.T) {
	cases := []struct {
		name, file, body, wantErr string
	}{
		{
			name:    "hash prefix instead of full hash",
			file:    "5c80c4969b8f.yaml",
			body:    "hash: 5c80c4969b8f\nreason: r\nrecorded: \"2026-08-05\"\nby: me\n",
			wantErr: "64 lowercase hex",
		},
		{
			name:    "uppercase hex",
			file:    strings.ToUpper(hashA) + ".yaml",
			body:    "hash: " + strings.ToUpper(hashA) + "\nreason: r\nrecorded: \"2026-08-05\"\nby: me\n",
			wantErr: "64 lowercase hex",
		},
		{
			name:    "filename does not match the hash field",
			file:    hashB + ".yaml",
			body:    validBody(hashA),
			wantErr: "filename",
		},
		{
			name:    "missing reason",
			file:    hashA + ".yaml",
			body:    "hash: " + hashA + "\nrecorded: \"2026-08-05\"\nby: me\n",
			wantErr: "reason",
		},
		{
			name:    "missing by",
			file:    hashA + ".yaml",
			body:    "hash: " + hashA + "\nreason: r\nrecorded: \"2026-08-05\"\n",
			wantErr: "by",
		},
		{
			name:    "missing recorded",
			file:    hashA + ".yaml",
			body:    "hash: " + hashA + "\nreason: r\nby: me\n",
			wantErr: "recorded",
		},
		{
			name:    "malformed yaml",
			file:    hashA + ".yaml",
			body:    "hash: [unclosed\n",
			wantErr: "quarantine",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			writeEntry(t, dir, tc.file, tc.body)
			_, err := Load(dir)
			if err == nil {
				t.Fatal("want an error, got nil - a malformed entry must refuse, not be skipped")
			}
			if !strings.Contains(err.Error(), tc.wantErr) {
				t.Errorf("error = %v, want it to mention %q", err, tc.wantErr)
			}
		})
	}
}

// Non-yaml files are ignored so a README or a stray editor backup beside the
// entries does not brick scoring.
func TestLoadIgnoresNonYAMLFiles(t *testing.T) {
	dir := t.TempDir()
	writeEntry(t, dir, hashA+".yaml", validBody(hashA))
	writeEntry(t, dir, "README.md", "notes about why these are quarantined\n")
	s, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if s.Len() != 1 {
		t.Errorf("Len = %d, want 1", s.Len())
	}
}

func upstreamFS(hash string) fstest.MapFS {
	return fstest.MapFS{
		"advisories/" + hash + ".yaml": &fstest.MapFile{Data: []byte(
			"hash: " + hash + "\n" +
				"reason: \"corpus bundle found bad by upstream\"\n" +
				"recorded: \"2026-08-01\"\n" +
				"by: \"rigbench maintainers\"\n")},
	}
}

func TestLoadWithUnionsUpstreamAndLocal(t *testing.T) {
	dir := t.TempDir()
	writeEntry(t, dir, hashB+".yaml", validBody(hashB))

	s, err := LoadWith(dir, upstreamFS(hashA))
	if err != nil {
		t.Fatalf("LoadWith: %v", err)
	}
	if s.Len() != 2 {
		t.Fatalf("Len = %d, want 2 (one upstream, one local)", s.Len())
	}
	up, ok := s.Excluded(hashA)
	if !ok || up.Source != "upstream" {
		t.Errorf("hashA: ok=%v source=%q, want true/upstream", ok, up.Source)
	}
	lo, ok := s.Excluded(hashB)
	if !ok || lo.Source != "local" {
		t.Errorf("hashB: ok=%v source=%q, want true/local", ok, lo.Source)
	}
}

// An upstream advisory is ADVISORY: a maintainer may not make an
// unappealable claim about another operator's data.
func TestLocalUnquarantineSuppressesUpstreamAdvisory(t *testing.T) {
	dir := t.TempDir()
	writeEntry(t, dir, hashA+".yaml",
		"hash: "+hashA+"\nunquarantine: true\n"+
			"reason: \"re-verified on our hardware, the upstream advisory does not apply here\"\n"+
			"recorded: \"2026-08-08\"\nby: \"operator\"\n")

	s, err := LoadWith(dir, upstreamFS(hashA))
	if err != nil {
		t.Fatalf("LoadWith: %v", err)
	}
	if _, ok := s.Excluded(hashA); ok {
		t.Error("a local unquarantine must suppress the upstream advisory")
	}
}

// unquarantine has no meaning for a local entry - deleting the file is how an
// operator un-quarantines their own bundle - so it must not become a way to
// write a local entry that excludes nothing and reads as if it does.
func TestLocalUnquarantineWithNoUpstreamIsNotAnError(t *testing.T) {
	dir := t.TempDir()
	writeEntry(t, dir, hashA+".yaml",
		"hash: "+hashA+"\nunquarantine: true\n"+
			"reason: \"nothing upstream to suppress\"\nrecorded: \"2026-08-08\"\nby: \"operator\"\n")

	s, err := LoadWith(dir, fstest.MapFS{})
	if err != nil {
		t.Fatalf("LoadWith: %v", err)
	}
	if _, ok := s.Excluded(hashA); ok {
		t.Error("an unquarantine entry must never itself exclude a bundle")
	}
}

// A local entry for the same hash replaces the upstream one: the operator's
// own record of their own corpus is the more specific claim.
func TestLocalEntryReplacesUpstreamForSameHash(t *testing.T) {
	dir := t.TempDir()
	writeEntry(t, dir, hashA+".yaml", validBody(hashA))

	s, err := LoadWith(dir, upstreamFS(hashA))
	if err != nil {
		t.Fatalf("LoadWith: %v", err)
	}
	e, ok := s.Excluded(hashA)
	if !ok {
		t.Fatal("hashA must still be excluded")
	}
	if e.Source != "local" {
		t.Errorf("Source = %q, want local to win over upstream", e.Source)
	}
}

// The shipped binary must load its own embedded advisories without error,
// whatever they happen to contain.
func TestEmbeddedAdvisoriesLoad(t *testing.T) {
	if _, err := Load(filepath.Join(t.TempDir(), "none")); err != nil {
		t.Fatalf("Load with embedded advisories: %v", err)
	}
}
