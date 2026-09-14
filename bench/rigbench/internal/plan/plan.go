// Package plan models and executes an ordered set of workloads.
package plan

import (
	"fmt"
	"os"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/bunnystrike/rigbench/internal/store"
)

// Plan is one matrix of work: every workload in Workloads is run Passes
// times, and MaxSpreadPct is the maximum acceptable relative spread across
// those passes before a figure is considered noisy rather than measured.
type Plan struct {
	Name         string     `yaml:"name"`
	Tier         string     `yaml:"tier"`
	Passes       int        `yaml:"passes"`
	MaxSpreadPct float64    `yaml:"max_spread_pct"`
	Workloads    []Workload `yaml:"workloads"`
}

// Workload names one workload in a plan, plus the optional constraints that
// say WHICH of its comparable populations to score.
//
// The constraints exist because store.SelectRuns refuses when more than one
// population matches: a corpus holding both 1440p and 4K passes for the same
// workload cannot be scored without someone saying which is meant, and a plan
// file is the right place to say it - versioned and reviewed, like the
// workload list itself, rather than remembered in shell history.
//
// CacheWarmed and Primed are POINTERS so "unspecified" is distinguishable
// from "explicitly false". An unspecified constraint does not filter; it
// leaves that dimension free, and if the corpus varies along it the request
// refuses rather than picking.
type Workload struct {
	ID          string            `yaml:"id"`
	Settings    map[string]string `yaml:"settings"`
	CacheWarmed *bool             `yaml:"cache_warmed"`
	Primed      *bool             `yaml:"primed"`
}

// UnmarshalYAML accepts either a bare workload name or a mapping. Both forms
// are supported permanently, not transitionally: plans/tier0.yaml and every
// plan that names synthetic workloads have nothing to constrain, and forcing
// them into a mapping would be noise.
func (w *Workload) UnmarshalYAML(n *yaml.Node) error {
	if n.Kind == yaml.ScalarNode {
		var id string
		if err := n.Decode(&id); err != nil {
			return err
		}
		if strings.TrimSpace(id) == "" {
			return fmt.Errorf("plan: empty workload name")
		}
		*w = Workload{ID: id}
		return nil
	}
	if n.Kind != yaml.MappingNode {
		return fmt.Errorf("plan: a workload entry must be a name or a mapping with an id")
	}
	// The alias type sheds the UnmarshalYAML method, so this Decode does not
	// recurse back into this function.
	type raw Workload
	var r raw
	if err := n.Decode(&r); err != nil {
		return err
	}
	if strings.TrimSpace(r.ID) == "" {
		return fmt.Errorf("plan: a workload mapping requires an id")
	}
	*w = Workload(r)
	return nil
}

// Filter converts this workload's constraints into the store's selector.
// A workload with no constraints yields the zero Filter, which matches every
// population - so a bare-string plan entry behaves exactly as before on a
// corpus with only one population, and refuses on one with several.
func (w Workload) Filter() store.Filter {
	return store.Filter{Settings: w.Settings, CacheWarmed: w.CacheWarmed, Primed: w.Primed}
}

// WorkloadIDs is the plain list of workload names, for callers that only need
// identity - the /api/plans summary (catalog.go's handlePlans), which reports
// which workloads a plan sweeps without needing their settings/cache/primed
// constraints.
func (p Plan) WorkloadIDs() []string {
	out := make([]string, 0, len(p.Workloads))
	for _, w := range p.Workloads {
		out = append(out, w.ID)
	}
	return out
}

// Load reads and validates a plan file. A single-pass plan and an empty
// workload list are both rejected outright rather than silently accepted:
// one pass has no spread to check against MaxSpreadPct, and no workloads
// means the plan can never produce a bundle - both are almost certainly
// typos, not deliberate choices, so Load refuses them rather than running
// something the caller probably didn't mean.
func Load(path string) (Plan, error) {
	var p Plan
	b, err := os.ReadFile(path)
	if err != nil {
		return p, err
	}
	if err := yaml.Unmarshal(b, &p); err != nil {
		return p, fmt.Errorf("plan %s: %w", path, err)
	}
	// >= 2, not >= 1: one pass has no spread to check against MaxSpreadPct,
	// so a single-pass plan can never produce a figure whose consistency
	// means anything. score.minPasses enforces the same floor at the other
	// end of the pipeline; this catches it at the point where a human wrote
	// the number down.
	if p.Passes < 2 {
		return p, fmt.Errorf("plan %s: passes must be >= 2 (one pass has no spread to check)", path)
	}
	if len(p.Workloads) == 0 {
		return p, fmt.Errorf("plan %s: no workloads", path)
	}
	if p.MaxSpreadPct <= 0 {
		p.MaxSpreadPct = 5
	}
	return p, nil
}
