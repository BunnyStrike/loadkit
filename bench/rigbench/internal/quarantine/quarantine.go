// Package quarantine records which sealed bundles must never contribute to a
// score, keyed by bundle hash.
//
// WHY THIS IS NOT A COLUMN IN THE SQLITE INDEX: cmd/rigbench/index.go states
// that the index "is a derived index and may be rebuilt from them at any
// time". A quarantined flag stored there would be erased by the next
// `rigbench index`, silently re-admitting contaminated bundles to scoring -
// the precise failure this package exists to prevent. So the state lives in
// files, beside the corpus it describes.
//
// WHY IT IS NOT A FIELD IN THE BUNDLE EITHER: bundles are hash-sealed.
// Adding a manifest field re-marshals the struct and changes every bundle's
// hash. Sealed evidence cannot be annotated after the fact, so an exclusion
// has to be recorded next to the evidence rather than inside it.
//
// ONE FILE PER ENTRY, not one shared list: two operators adding exclusions
// independently never touch the same file, so there is no merge conflict and
// no append race. That is the whole reason for the directory shape.
package quarantine

import (
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	"gopkg.in/yaml.v3"
)

// bundleHashRe is the exact shape of a sealed bundle hash. Matching is exact
// and never by prefix: an ambiguous prefix could exclude the wrong evidence
// or - worse - silently fail to exclude the right one, and a quiet wrong
// answer is the one outcome this project refuses.
var bundleHashRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

// Entry is one exclusion. Reason, Recorded and By are all REQUIRED, and that
// is a multi-user decision rather than bookkeeping fussiness: for a single
// operator the reason is a note to self, but for a second person reading
// someone else's quarantine it is the only basis on which to judge whether
// they agree with the exclusion. An anonymous, unexplained exclusion is not
// reviewable.
type Entry struct {
	Hash     string `yaml:"hash"`
	Reason   string `yaml:"reason"`
	Recorded string `yaml:"recorded"`
	By       string `yaml:"by"`

	// Unquarantine suppresses an UPSTREAM advisory for this hash. It has no
	// effect if no upstream advisory names the hash - an operator who wants
	// to un-quarantine their own bundle deletes the local entry file instead;
	// this field can only ever remove someone else's exclusion, never grant
	// one. See LoadWith for the precedence this implements.
	Unquarantine bool `yaml:"unquarantine"`

	// Source is "local" or "upstream", set at load time rather than read
	// from the file, so an operator cannot mislabel where an exclusion came
	// from. Reported to the user so they can see which layer excluded a
	// bundle.
	Source string `yaml:"-"`
}

// Set is a loaded collection of exclusions. The zero value is usable and
// excludes nothing, so a caller that never loads one behaves exactly as the
// code did before this package existed - failing toward "score everything the
// operator indexed", which is the pre-existing behaviour, rather than toward
// some subtler half-applied state.
type Set struct {
	byHash map[string]Entry
}

// Excluded reports whether hash must be kept out of every aggregate.
func (s Set) Excluded(hash string) (Entry, bool) {
	e, ok := s.byHash[hash]
	return e, ok
}

// Len is the number of exclusions in the set.
func (s Set) Len() int { return len(s.byHash) }

// NewForTest builds a Set directly. It exists so packages that consume a Set
// can test their own filtering without writing entry files; production code
// must use Load, which validates.
func NewForTest(m map[string]Entry) Set { return Set{byHash: m} }

// advisoriesFS carries the exclusions shipped with rigbench itself. It must
// live under this package's own directory because go:embed cannot reach
// outside it - the same constraint internal/schema/schema.go records.
//
// The directory holds a README and, normally, no entries at all: an upstream
// advisory is for a bundle in a PUBLISHED corpus later found bad, which is
// rare. The embed pattern includes the README harmlessly - Load skips
// non-.yaml files.
//
//go:embed advisories
var advisoriesFS embed.FS

// Load reads the embedded upstream advisories and unions the operator's local
// directory over them. See LoadWith for the precedence rules.
func Load(dir string) (Set, error) {
	return LoadWith(dir, advisoriesFS)
}

// LoadWith is Load with an injectable upstream layer, so tests can exercise
// the union and override rules without committing fixture advisories into the
// shipped binary.
//
// Precedence, in order:
//  1. Upstream advisories load first.
//  2. A local entry for the same hash REPLACES the upstream one - the
//     operator's record of their own corpus is the more specific claim.
//  3. A local entry with unquarantine: true REMOVES the upstream advisory.
//     Upstream advisories are advisory: a maintainer may not make an
//     unappealable claim about someone else's data.
//
// A MISSING local directory is not an error - most corpora have no local
// exclusions at all, and requiring an empty directory to exist would make the
// common case fail. A malformed entry, by contrast, IS a hard error in either
// layer: skipping it would let a contaminated bundle score silently because
// of a typo, so this refuses instead.
func LoadWith(dir string, upstream fs.FS) (Set, error) {
	s := Set{byHash: map[string]Entry{}}

	if upstream != nil {
		ents, err := fs.ReadDir(upstream, "advisories")
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return Set{}, fmt.Errorf("quarantine: read embedded advisories: %w", err)
		}
		for _, de := range ents {
			if de.IsDir() || !strings.HasSuffix(de.Name(), ".yaml") {
				continue
			}
			p := path.Join("advisories", de.Name())
			b, err := fs.ReadFile(upstream, p)
			if err != nil {
				return Set{}, fmt.Errorf("quarantine: read %s: %w", p, err)
			}
			e, err := parseEntry(b, de.Name(), p, "upstream")
			if err != nil {
				return Set{}, err
			}
			s.byHash[e.Hash] = e
		}
	}

	ents, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return Set{}, fmt.Errorf("quarantine: read %s: %w", dir, err)
	}
	for _, de := range ents {
		if de.IsDir() || !strings.HasSuffix(de.Name(), ".yaml") {
			continue
		}
		e, err := loadEntry(filepath.Join(dir, de.Name()), "local")
		if err != nil {
			return Set{}, err
		}
		if e.Unquarantine {
			// Deleting beats disabling for a local entry, so this only ever
			// means "suppress the upstream advisory". Whether one existed or
			// not, the result is the same: this hash is not excluded.
			if _, had := s.byHash[e.Hash]; !had {
				fmt.Fprintf(os.Stderr, "quarantine: %s carries unquarantine: true but no upstream advisory names that hash; ignoring\n", e.Hash)
			}
			delete(s.byHash, e.Hash)
			continue
		}
		s.byHash[e.Hash] = e
	}
	return s, nil
}

// loadEntry parses and fully validates one entry file. Every validation
// failure returns an error naming the file, because the operator's next
// action is to open and fix that exact file.
func loadEntry(path, source string) (Entry, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return Entry{}, fmt.Errorf("quarantine: read %s: %w", path, err)
	}
	return parseEntry(b, filepath.Base(path), path, source)
}

// parseEntry is split out from loadEntry so the embedded upstream advisories
// in LoadWith - which are read out of an fs.FS, never off disk - validate
// through exactly the same code: one validation path, not two that could
// drift. An advisory shipped in the binary and an entry an operator wrote by
// hand must be held to the same rules, or the weaker path becomes the way a
// bad exclusion gets in.
func parseEntry(b []byte, base, where, source string) (Entry, error) {
	var e Entry
	if err := yaml.Unmarshal(b, &e); err != nil {
		return Entry{}, fmt.Errorf("quarantine %s: %w", where, err)
	}
	if !bundleHashRe.MatchString(e.Hash) {
		return Entry{}, fmt.Errorf("quarantine %s: hash %q is not 64 lowercase hex characters; "+
			"full bundle hashes only, prefixes are never matched", where, e.Hash)
	}
	// The filename must equal the hash. This catches copy-paste drift, where
	// an entry file is duplicated and its body edited but its name left
	// alone - which would otherwise quarantine the wrong bundle and leave the
	// intended one scoring.
	if name := strings.TrimSuffix(base, ".yaml"); name != e.Hash {
		return Entry{}, fmt.Errorf("quarantine %s: filename %q does not match hash field %q; "+
			"the file must be named <hash>.yaml", where, name, e.Hash)
	}
	if strings.TrimSpace(e.Reason) == "" {
		return Entry{}, fmt.Errorf("quarantine %s: reason is required - an exclusion nobody can evaluate is not reviewable", where)
	}
	if strings.TrimSpace(e.Recorded) == "" {
		return Entry{}, fmt.Errorf("quarantine %s: recorded is required", where)
	}
	if strings.TrimSpace(e.By) == "" {
		return Entry{}, fmt.Errorf("quarantine %s: by is required", where)
	}
	e.Source = source
	return e, nil
}
