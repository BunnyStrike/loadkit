package vision

import "strings"

// ExpectedRead is one hand-authored ground-truth setting for the eval.
type ExpectedRead struct {
	Name  string
	Value string
}

// EvalResult tallies how many expected settings the reader read (by name) and
// how many it also got the value right on.
type EvalResult struct {
	Total     int
	NameHits  int
	ValueHits int
}

func (e EvalResult) NameAccuracy() float64 {
	if e.Total == 0 {
		return 0
	}
	return float64(e.NameHits) / float64(e.Total)
}

func (e EvalResult) ValueAccuracy() float64 {
	if e.Total == 0 {
		return 0
	}
	return float64(e.ValueHits) / float64(e.Total)
}

func evalNorm(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

// ScoreReads compares reader output against ground truth. Matching is
// normalized (trim+lowercase); each expected setting is counted once.
func ScoreReads(expected []ExpectedRead, got []SettingRead) EvalResult {
	res := EvalResult{Total: len(expected)}
	index := map[string]string{} // normalized name -> normalized value
	for _, g := range got {
		index[evalNorm(g.Name)] = evalNorm(g.Value)
	}
	for _, e := range expected {
		gv, ok := index[evalNorm(e.Name)]
		if !ok {
			continue
		}
		res.NameHits++
		if gv == evalNorm(e.Value) {
			res.ValueHits++
		}
	}
	return res
}
