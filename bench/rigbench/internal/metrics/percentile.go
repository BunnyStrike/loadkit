package metrics

import "sort"

// percentile returns the nearest-rank percentile of sorted ascending data.
// p is 0..100.
func percentile(sorted []float64, p float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	rank := int(float64(len(sorted))*p/100 + 0.5)
	if rank < 1 {
		rank = 1
	}
	if rank > len(sorted) {
		rank = len(sorted)
	}
	return sorted[rank-1]
}

// meanSlowest returns the mean of the slowest fraction of frametimes.
// frac is 0..1 (0.01 = slowest 1%). Always includes at least one frame.
func meanSlowest(sorted []float64, frac float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	n := int(float64(len(sorted)) * frac)
	if n < 1 {
		n = 1
	}
	sum := 0.0
	for _, v := range sorted[len(sorted)-n:] {
		sum += v
	}
	return sum / float64(n)
}

func sortedCopy(in []float64) []float64 {
	out := make([]float64, len(in))
	copy(out, in)
	sort.Float64s(out)
	return out
}

func median(values []float64) float64 {
	return percentile(sortedCopy(values), 50)
}
