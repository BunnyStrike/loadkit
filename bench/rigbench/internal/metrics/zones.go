package metrics

import "github.com/bunnystrike/rigbench/internal/capture"

// ZoneSpan is one declared zone of a zoned workload (superbench).
type ZoneSpan struct {
	ID       string
	Name     string
	TStartMs float64
	TEndMs   float64
}

// Zone is one zone's figures (superbench spec §7.3), computed over the zone's
// own frames only - transition frames are excluded. AvgFPS is
// 1000*frames/sum(frametime), the definition the harness's zone_summary uses,
// so the two reconcile. The lows and p99 reuse Compute's exact definitions.
// GPU figures are null when the driver gave no GPU timing for the run.
type Zone struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	TStartMs       float64  `json:"t_start_ms"`
	TEndMs         float64  `json:"t_end_ms"`
	Frames         int      `json:"frames"`
	AvgFPS         float64  `json:"avg_fps"`
	Low1PctFPS     float64  `json:"low_1pct_fps"`
	Low01PctFPS    float64  `json:"low_01pct_fps"`
	P99FrametimeMs float64  `json:"p99_frametime_ms"`
	GPUMsAvg       *float64 `json:"gpu_ms_avg"`
	GPUShare       *float64 `json:"gpu_share"`
}

// ComputeZones returns one Zone per span, in span order. labels (and gpuMs,
// when non-nil) are parallel to frames.
func ComputeZones(frames []capture.Frame, labels []string, gpuMs []float64, spans []ZoneSpan) []Zone {
	out := make([]Zone, 0, len(spans))
	for _, s := range spans {
		z := Zone{ID: s.ID, Name: s.Name, TStartMs: s.TStartMs, TEndMs: s.TEndMs}
		var ft, gpu []float64
		for i, f := range frames {
			if i >= len(labels) || labels[i] != s.ID {
				continue
			}
			ft = append(ft, f.FrametimeMs)
			if gpuMs != nil && i < len(gpuMs) {
				gpu = append(gpu, gpuMs[i])
			}
		}
		z.Frames = len(ft)
		if len(ft) == 0 {
			out = append(out, z)
			continue
		}
		var sum float64
		for _, v := range ft {
			sum += v
		}
		z.AvgFPS = 1000 * float64(len(ft)) / sum
		sorted := sortedCopy(ft)
		if v := meanSlowest(sorted, 0.01); v > 0 {
			z.Low1PctFPS = 1000 / v
		}
		if v := meanSlowest(sorted, 0.001); v > 0 {
			z.Low01PctFPS = 1000 / v
		}
		z.P99FrametimeMs = percentile(sorted, 99)
		if len(gpu) == len(ft) {
			var g float64
			for _, v := range gpu {
				g += v
			}
			avg := g / float64(len(gpu))
			share := avg / (sum / float64(len(ft)))
			z.GPUMsAvg, z.GPUShare = &avg, &share
		}
		out = append(out, z)
	}
	return out
}
