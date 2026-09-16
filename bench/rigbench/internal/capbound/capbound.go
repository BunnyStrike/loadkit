// Package capbound decides whether a candidate benchmark vantage is GPU-bound
// (measures the hardware) or merely cap-bound (measures a refresh/config cap —
// the make-or-break trap where a scene pinned at 60 Hz reports the cap, not the
// GPU). It composes four signals: fps flat at a round cap, gpu_load headroom,
// an fps-responds-to-perturbation probe, and config VSync/frame-cap facts. It
// is a pure auto-rejector; the mandatory human GPU-bound confirm is a separate
// review-gate step (spec §8).
package capbound

import (
	"fmt"
	"math"
)

const (
	ClassGPUBound     = "gpu_bound"
	ClassCapBound     = "cap_bound"
	ClassInconclusive = "inconclusive"
)

// Sample is one vantage's fps + gpu_load over a sampling window. GPULoad* are
// percentages 0..100. FrameCapHz is metrics.Compute's detected hard cap (nil
// when none was found).
type Sample struct {
	FPSAvg      float64
	FPS1PctLow  float64
	GPULoadMean float64
	GPULoadMax  float64
	FrameCapHz  *float64
	Frames      int
}

// Config carries the thresholds and the game's config VSync/cap facts (from the
// slice-1 capabilities artifact).
type Config struct {
	RefreshHz       int
	ConfigVSync     bool
	ConfigCapHz     int
	GPUBusyFloorPct float64
	CapEpsilonHz    float64
	PerturbDropFrac float64
	RoundCaps       []int
}

// DefaultConfig returns tuned defaults; refreshHz 0 means unknown.
func DefaultConfig(refreshHz int) Config {
	return Config{
		RefreshHz:       refreshHz,
		GPUBusyFloorPct: 90,
		CapEpsilonHz:    2.0,
		PerturbDropFrac: 0.06,
		RoundCaps:       []int{30, 60, 72, 90, 120, 144, 165, 240},
	}
}

// Verdict is the classification plus a confidence 0..1 and the reasons that drove it.
type Verdict struct {
	Class      string
	Confidence float64
	Reasons    []string
}

func (c Config) capCandidates() []int {
	caps := append([]int{}, c.RoundCaps...)
	if c.RefreshHz > 0 {
		caps = append(caps, c.RefreshHz)
	}
	if c.ConfigCapHz > 0 {
		caps = append(caps, c.ConfigCapHz)
	}
	return caps
}

func nearAnyCap(fps float64, caps []int, eps float64) (int, bool) {
	for _, c := range caps {
		if math.Abs(fps-float64(c)) <= eps {
			return c, true
		}
	}
	return 0, false
}

// Classify decides the vantage. perturbed may be nil (no perturbation sample taken).
func Classify(base Sample, perturbed *Sample, cfg Config) Verdict {
	demanding := base.GPULoadMean >= cfg.GPUBusyFloorPct
	gpuHeadroom := base.GPULoadMean < cfg.GPUBusyFloorPct
	capHz, fpsNearCap := nearAnyCap(base.FPSAvg, cfg.capCandidates(), cfg.CapEpsilonHz)
	detectedCap := base.FrameCapHz != nil
	configCap := cfg.ConfigVSync || cfg.ConfigCapHz > 0
	perturbResponds := perturbed != nil && base.FPSAvg > 0 &&
		(base.FPSAvg-perturbed.FPSAvg)/base.FPSAvg >= cfg.PerturbDropFrac

	// cap_bound: pinned at a cap, a cap signal explains it, and a heavier view
	// did NOT move fps.
	if fpsNearCap && (detectedCap || configCap) && !perturbResponds {
		reasons := []string{fmt.Sprintf("fps %.1f pinned near %dHz", base.FPSAvg, capHz)}
		n := 0
		if detectedCap {
			reasons = append(reasons, fmt.Sprintf("metrics detected a hard frame cap at %.0fHz", *base.FrameCapHz))
			n++
		}
		if configCap {
			if cfg.ConfigVSync {
				reasons = append(reasons, "config: VSync ON")
			}
			if cfg.ConfigCapHz > 0 {
				reasons = append(reasons, fmt.Sprintf("config: frame cap %dHz", cfg.ConfigCapHz))
			}
			n++
		}
		if gpuHeadroom {
			reasons = append(reasons, fmt.Sprintf("gpu_load %.0f%% has headroom below %.0f%%", base.GPULoadMean, cfg.GPUBusyFloorPct))
			n++
		}
		conf := 0.6
		if n >= 2 {
			conf = 0.8
		}
		if n >= 3 {
			conf = 0.95
		}
		return Verdict{Class: ClassCapBound, Confidence: conf, Reasons: reasons}
	}

	// gpu_bound: the GPU is working hard and either a heavier view drops fps, or
	// fps isn't sitting on a cap at all.
	if demanding && (perturbResponds || !fpsNearCap) {
		if perturbResponds {
			return Verdict{Class: ClassGPUBound, Confidence: 0.9, Reasons: []string{
				fmt.Sprintf("gpu_load %.0f%% and a heavier view dropped fps %.1f→%.1f", base.GPULoadMean, base.FPSAvg, perturbed.FPSAvg)}}
		}
		return Verdict{Class: ClassGPUBound, Confidence: 0.7, Reasons: []string{
			fmt.Sprintf("gpu_load %.0f%%, fps %.1f not sitting on a cap", base.GPULoadMean, base.FPSAvg)}}
	}

	reasons := []string{}
	if !demanding {
		reasons = append(reasons, fmt.Sprintf("gpu_load %.0f%% below demanding floor %.0f%%", base.GPULoadMean, cfg.GPUBusyFloorPct))
	}
	if fpsNearCap && !(detectedCap || configCap) {
		if perturbed == nil {
			reasons = append(reasons, fmt.Sprintf("fps near %dHz but no cap signal and no perturbation sample; take a perturbation sample", capHz))
		} else {
			reasons = append(reasons, fmt.Sprintf("fps near %dHz but no cap signal and perturbation did not move fps; needs human review", capHz))
		}
	}
	if len(reasons) == 0 {
		reasons = append(reasons, "signals do not agree; needs human review")
	}
	return Verdict{Class: ClassInconclusive, Confidence: 0.4, Reasons: reasons}
}
