package store

import (
	"encoding/json"
	"fmt"

	"github.com/bunnystrike/rigbench/internal/bundle"
)

// keyPayload is the canonical shape hashed into a settings key. Field order
// here IS the field order in the emitted JSON (encoding/json emits struct
// fields in declaration order), and encoding/json sorts map keys, so the
// encoding is fully deterministic for a given manifest.
type keyPayload struct {
	CacheWarmed bool              `json:"cache_warmed"`
	Primed      bool              `json:"primed"`
	Settings    map[string]string `json:"settings"`
}

// SettingsKey is a run's COMPARABILITY identity: the settings it was captured
// under, plus cache_warmed and primed.
//
// Why those last two are identity and not merely validity gates - this is the
// load-bearing decision of the whole change. A cold pass under-reports and an
// unprimed pass has unverified settings, so neither is comparable with its
// opposite. Keying on settings ALONE does not fix the corpus that motivated
// this: on the Steam Machine, 9 warm and 6 cold 4K passes share a resolution,
// so they would still pool, the aggregate would still be invalid because of
// the cold ones, and the warm passes would still be drowned - the exact
// failure being fixed. They therefore do double duty: still validity gates
// inside score.Aggregate_, and also selectors here.
//
// The encoding is canonical JSON rather than a delimiter-joined string
// because setting values are operator-authored: a value containing the
// delimiter could otherwise forge another population's key. JSON quoting
// makes that impossible without any escaping logic of our own.
//
// Values are kept LITERAL. "4k" and "3840x2160" produce different keys, which
// is correct - inventing equivalences is how a wrong number gets published.
// couchrig's display tiers are a separate concern, handled by
// NormalizeResolution at push time.
func SettingsKey(m bundle.Manifest) (string, error) {
	s := m.Settings
	if s == nil {
		// A run with no recorded settings is a real, legitimate population
		// ("we know nothing about how this was configured"), not an error.
		// Normalising nil to an empty map keeps its key stable and, more
		// importantly, non-empty: the migration in migrate.go uses the EMPTY
		// STRING as its "not yet backfilled" sentinel, so no real key may
		// ever be "".
		s = map[string]string{}
	}
	b, err := json.Marshal(keyPayload{CacheWarmed: m.CacheWarmed, Primed: m.Primed, Settings: s})
	if err != nil {
		return "", fmt.Errorf("store: encode settings key for bundle %s: %w", m.BundleHash, err)
	}
	return string(b), nil
}

// Population is one comparable group of passes: every pass sharing a
// settings key. Settings/CacheWarmed/Primed are decoded from the key so
// operator-facing messages can name what actually differs, rather than
// printing the raw key.
type Population struct {
	SettingsKey string
	Settings    map[string]string
	CacheWarmed bool
	Primed      bool
	Count       int
}

// DecodeSettingsKey recovers a Population's fields from its key. It fails
// rather than returning a zero Population, because a silently-zeroed
// population would be reported to the operator as "cache_warmed=false,
// no settings" - a confident description of something that was never read.
func DecodeSettingsKey(key string) (Population, error) {
	var p keyPayload
	if err := json.Unmarshal([]byte(key), &p); err != nil {
		return Population{}, fmt.Errorf("store: decode settings key %q: %w", key, err)
	}
	if p.Settings == nil {
		p.Settings = map[string]string{}
	}
	return Population{
		SettingsKey: key,
		Settings:    p.Settings,
		CacheWarmed: p.CacheWarmed,
		Primed:      p.Primed,
	}, nil
}

// Filter is a caller's PARTIAL constraint on which population to score.
// A nil CacheWarmed/Primed does not filter, and a Settings map constrains
// only the keys it names - see Matches.
type Filter struct {
	Settings    map[string]string
	CacheWarmed *bool
	Primed      *bool
}

// Matches reports whether p satisfies every constraint f names.
//
// Settings matching is a SUBSET match: each key in f.Settings must be present
// in p.Settings with an equal value, and keys f does not name do not
// constrain. That is what makes a partial filter useful - a plan can ask for
// "the 4K numbers" without also having to pin every unrelated setting.
//
// The consequence is deliberate: an under-specified filter can match more
// than one population, and SelectRuns then REFUSES and lists them rather than
// picking. The operator asked a question whose answer depends on a setting
// they did not pin, and the honest reply is to say so.
func (f Filter) Matches(p Population) bool {
	if f.CacheWarmed != nil && *f.CacheWarmed != p.CacheWarmed {
		return false
	}
	if f.Primed != nil && *f.Primed != p.Primed {
		return false
	}
	for k, v := range f.Settings {
		got, ok := p.Settings[k]
		if !ok || got != v {
			return false
		}
	}
	return true
}
