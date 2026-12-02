package capture

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// syntheticLog mirrors the REAL MangoHud structure recorded in the findings log
// (Task 2 fixtures, Device A / SteamOS Navi 33): a two-line system-info
// preamble, then the real per-frame header on line 3. frametime is
// milliseconds (not microseconds - the plan's original guess was wrong,
// proven by fps=141.938/frametime=7.04531 => 1000/141.938 = 7.045) and
// elapsed is nanoseconds. If the findings log ever shows different names or
// units, fix THIS constant to match reality - never adjust reality to match
// the plan.
const syntheticLog = `os,cpu,gpu,ram,kernel,driver,cpuscheduler
SteamOS,AMD Custom CPU 1772,AMD Radeon Graphics (RADV NAVI33),16236024,6.16.12-valve,,powersave
fps,frametime,cpu_load,cpu_power,gpu_load,cpu_temp,gpu_temp,gpu_core_clock,gpu_mem_clock,gpu_vram_used,gpu_power,ram_used,swap_used,process_rss,cpu_mhz,elapsed
60.0,16.6667,10,0,50,50,45,900,96,1.0,7,4.0,0.0,0,2400,0
60.0,16.6667,10,0,50,50,45,900,96,1.0,7,4.0,0.0,0,2400,16666700
30.0,33.3333,10,0,50,50,45,900,96,1.0,7,4.0,0.0,0,2400,33333400
`

func TestMangoHudParsesSyntheticLog(t *testing.T) {
	tr, err := NewMangoHud().Parse(strings.NewReader(syntheticLog))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 3; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	if got, want := tr.Frames[0].FrametimeMs, 16.6667; !closeTo(got, want, 0.001) {
		t.Errorf("Frames[0].FrametimeMs = %v, want ~%v", got, want)
	}
	if got, want := tr.Frames[2].FrametimeMs, 33.3333; !closeTo(got, want, 0.001) {
		t.Errorf("Frames[2].FrametimeMs = %v, want ~%v", got, want)
	}
	if got, want := tr.Frames[0].TimeMs, 0.0; !closeTo(got, want, 0.001) {
		t.Errorf("Frames[0].TimeMs = %v, want ~%v", got, want)
	}
	if got, want := tr.Frames[2].TimeMs, 33.3334; !closeTo(got, want, 0.001) {
		t.Errorf("Frames[2].TimeMs = %v, want ~%v", got, want)
	}
	if tr.Source != "mangohud" {
		t.Errorf("Source = %q, want %q", tr.Source, "mangohud")
	}
}

// corruptLog mirrors the real corruption diagnosed in the findings log
// ("MangoHud absolute-clock leak"): one row's frametime cell holds MangoHud's
// ~11.3-hour monotonic uptime instead of a per-frame delta, while its own
// elapsed column keeps advancing normally (~20ms, like every other row).
// Modelled directly on steamos-navi33-vkcube-1.csv row 4164: elapsed deltas
// of ~7ms surrounding a row whose elapsed delta is ~20ms but whose frametime
// reads ~40,700,000ms.
const corruptLog = `os,cpu,gpu,ram,kernel,driver,cpuscheduler
SteamOS,AMD Custom CPU 1772,AMD Radeon Graphics (RADV NAVI33),16236024,6.16.12-valve,,powersave
fps,frametime,cpu_load,cpu_power,gpu_load,cpu_temp,gpu_temp,gpu_core_clock,gpu_mem_clock,gpu_vram_used,gpu_power,ram_used,swap_used,process_rss,cpu_mhz,elapsed
145.567,6.8697,15.8516,0,6,54,47,1014,96,1.06114,7,4.24372,0.0423317,0,4840,28876289085
160.876,6.21595,15.8516,0,6,54,47,1014,96,1.06114,7,4.24372,0.0423317,0,4840,28882507508
2.45665e-05,4.07058e+07,15.8516,0,6,54,47,1014,96,1.06114,7,4.24372,0.0423317,0,4840,28902507508
688.186,1.45309,14.4105,0,6,54,47,1014,96,1.25024,7,4.25024,0.0423317,0,4840,28903956756
`

func TestMangoHudFlagsAbsoluteClockLeak(t *testing.T) {
	tr, err := NewMangoHud().Parse(strings.NewReader(corruptLog))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 4; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	for i, want := range []bool{false, false, true, false} {
		if got := tr.Frames[i].Corrupt; got != want {
			t.Errorf("Frames[%d].Corrupt = %v, want %v", i, got, want)
		}
	}
	if got, want := tr.CorruptFrames, 1; got != want {
		t.Fatalf("CorruptFrames = %d, want %d", got, want)
	}
	valid := tr.ValidFrames()
	if got, want := len(valid), 3; got != want {
		t.Fatalf("len(ValidFrames()) = %d, want %d", got, want)
	}
	for _, f := range valid {
		if f.Corrupt {
			t.Errorf("ValidFrames() contains a Corrupt frame: %+v", f)
		}
	}
}

// stutterLog contains a GENUINE 500ms stutter: a frame whose frametime is
// huge (500ms, versus a steady ~6.9ms elsewhere) but whose own elapsed delta
// agrees with it almost exactly - because the frame really did take 500ms,
// and the elapsed clock (trustworthy; the findings log) advanced by the same
// amount. This is the case the detection rule must NEVER flag: a real
// stutter is the exact event rigbench exists to measure, and the low-fps
// metrics (fps_1pct_low, fps_0p1pct_low) are worthless if stutters are
// silently filtered out along with the corrupt rows.
const stutterLog = `os,cpu,gpu,ram,kernel,driver,cpuscheduler
SteamOS,AMD Custom CPU 1772,AMD Radeon Graphics (RADV NAVI33),16236024,6.16.12-valve,,powersave
fps,frametime,cpu_load,cpu_power,gpu_load,cpu_temp,gpu_temp,gpu_core_clock,gpu_mem_clock,gpu_vram_used,gpu_power,ram_used,swap_used,process_rss,cpu_mhz,elapsed
144.755,6.90821,5.95041,0,7,53,47,969,96,1.06078,7,4.14019,0.0423317,0,2396,13866588
144.755,6.90821,5.95041,0,7,53,47,969,96,1.06078,7,4.14019,0.0423317,0,2396,20774798
2.0,500.0,5.95041,0,7,53,47,969,96,1.06078,7,4.14019,0.0423317,0,2396,520774798
144.755,6.90821,5.95041,0,7,53,47,969,96,1.06078,7,4.14019,0.0423317,0,2396,527682998
`

func TestMangoHudDoesNotFlagGenuineStutter(t *testing.T) {
	tr, err := NewMangoHud().Parse(strings.NewReader(stutterLog))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 4; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	stutter := tr.Frames[2]
	if got, want := stutter.FrametimeMs, 500.0; !closeTo(got, want, 0.001) {
		t.Fatalf("stutter frame FrametimeMs = %v, want ~%v", got, want)
	}
	if stutter.Corrupt {
		t.Fatalf("genuine 500ms stutter was flagged Corrupt - this would silently delete the exact event rigbench measures")
	}
	if got, want := tr.CorruptFrames, 0; got != want {
		t.Fatalf("CorruptFrames = %d, want %d", got, want)
	}
	if got, want := len(tr.ValidFrames()), 4; got != want {
		t.Fatalf("len(ValidFrames()) = %d, want %d (stutter must stay in)", got, want)
	}
}

// firstFrameCorruptLog puts the absolute-clock-leak corruption on the VERY
// FIRST data row - the case isCorruptFrametime structurally cannot catch,
// since frame 0 has no predecessor to diff against. The span-based rule
// (isImplausibleForSpan, trace.go) needs no predecessor: the corrupt row's
// frametime (~4.07e7ms) vastly exceeds the whole capture's ~14ms span, which
// no genuine frame could ever do.
const firstFrameCorruptLog = `os,cpu,gpu,ram,kernel,driver,cpuscheduler
SteamOS,AMD Custom CPU 1772,AMD Radeon Graphics (RADV NAVI33),16236024,6.16.12-valve,,powersave
fps,frametime,cpu_load,cpu_power,gpu_load,cpu_temp,gpu_temp,gpu_core_clock,gpu_mem_clock,gpu_vram_used,gpu_power,ram_used,swap_used,process_rss,cpu_mhz,elapsed
2.45665e-05,4.07058e+07,15.8516,0,6,54,47,1014,96,1.06114,7,4.24372,0.0423317,0,4840,1000000
145.567,6.8697,15.8516,0,6,54,47,1014,96,1.06114,7,4.24372,0.0423317,0,4840,8000000
160.876,6.21595,15.8516,0,6,54,47,1014,96,1.06114,7,4.24372,0.0423317,0,4840,15000000
`

func TestMangoHudFlagsCorruptFirstFrame(t *testing.T) {
	tr, err := NewMangoHud().Parse(strings.NewReader(firstFrameCorruptLog))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 3; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	for i, want := range []bool{true, false, false} {
		if got := tr.Frames[i].Corrupt; got != want {
			t.Errorf("Frames[%d].Corrupt = %v, want %v", i, got, want)
		}
	}
	if !tr.Frames[0].Corrupt {
		t.Fatalf("Frames[0].Corrupt = false, want true - the corrupt row IS the first row, so the delta rule (no predecessor) cannot catch it; the span rule must")
	}
	if got, want := tr.CorruptFrames, 1; got != want {
		t.Fatalf("CorruptFrames = %d, want %d", got, want)
	}
	if !tr.HasCorruption() {
		t.Fatalf("HasCorruption() = false, want true")
	}
	valid := tr.ValidFrames()
	if got, want := len(valid), 2; got != want {
		t.Fatalf("len(ValidFrames()) = %d, want %d", got, want)
	}
}

// TestMangoHudSingleRowDoesNotPanic documents the degenerate case where the
// span rule has nothing to compare against: a single-row trace has a total
// span of 0 (DurationMs() = last.TimeMs - first.TimeMs, and there is only
// one frame), so isImplausibleForSpan deliberately reports false rather than
// flag every single-frame trace as corrupt by definition. The delta rule is
// equally inapplicable (no predecessor), so the lone frame stays
// Corrupt=false - there is no second data point in the file to judge it
// against by any rule in this package.
func TestMangoHudSingleRowDoesNotFlagFalsely(t *testing.T) {
	const singleRowLog = `os,cpu,gpu,ram,kernel,driver,cpuscheduler
SteamOS,AMD Custom CPU 1772,AMD Radeon Graphics (RADV NAVI33),16236024,6.16.12-valve,,powersave
fps,frametime,cpu_load,cpu_power,gpu_load,cpu_temp,gpu_temp,gpu_core_clock,gpu_mem_clock,gpu_vram_used,gpu_power,ram_used,swap_used,process_rss,cpu_mhz,elapsed
144.755,6.90821,5.95041,0,7,53,47,969,96,1.06078,7,4.14019,0.0423317,0,2396,13866588
`
	tr, err := NewMangoHud().Parse(strings.NewReader(singleRowLog))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 1; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	if tr.Frames[0].Corrupt {
		t.Fatalf("Frames[0].Corrupt = true, want false - a single-row file has no second data point to judge it against")
	}
	if got, want := tr.CorruptFrames, 0; got != want {
		t.Fatalf("CorruptFrames = %d, want %d", got, want)
	}
}

func TestMangoHudRejectsUnknownHeader(t *testing.T) {
	_, err := NewMangoHud().Parse(strings.NewReader("alpha,beta\n1,2\n"))
	if err == nil {
		t.Fatal("Parse() error = nil, want ErrUnknownHeader")
	}
	if !strings.Contains(err.Error(), "unrecognised") {
		t.Fatalf("Parse() error = %v, want an unrecognised-header error", err)
	}
}

// wantCorruptFrames is the known corrupt-row count per real fixture, verified
// by direct inspection (the findings log, "MangoHud absolute-clock leak") and by
// `grep -c 'e+07'` over each file. Recorded here as an exact expectation
// (not a tolerance band) because these fixtures are fixed, committed files -
// unlike the frame count or duration, the corrupt count for a specific byte
// sequence can never legitimately change.
var wantCorruptFrames = map[string]int{
	"steamos-navi33-vkcube-1.csv": 7,
	"steamos-navi33-vkcube-2.csv": 1,
}

// TestMangoHudRealFixtures asserts invariants over every committed real log.
// It deliberately asserts properties, not values: the values depend on which
// machine captured them. The one exception is DurationMs: every fixture is a
// 60s capture (the findings log), so a duration far from 60000ms is the specific
// signature of a unit conversion bug (e.g. treating frametime as microseconds
// instead of milliseconds would not move this number - but treating elapsed's
// unit wrong would, and this is the check the original plan lacked).
func TestMangoHudRealFixtures(t *testing.T) {
	paths, err := filepath.Glob("../../testdata/mangohud/*.csv")
	if err != nil {
		t.Fatal(err)
	}
	if len(paths) == 0 {
		t.Skip("no real fixtures committed yet - Task 2 must land first")
	}
	for _, p := range paths {
		t.Run(filepath.Base(p), func(t *testing.T) {
			f, err := os.Open(p)
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()

			tr, err := NewMangoHud().Parse(f)
			if err != nil {
				t.Fatalf("Parse(%s) error = %v", p, err)
			}
			if len(tr.Frames) < 100 {
				t.Fatalf("only %d frames - a 60s capture should have far more", len(tr.Frames))
			}

			// The real fixtures contain a handful of genuine MangoHud
			// artifacts: an isolated row where fps reads ~2.4e-05 and
			// frametime reads ~4e7ms (e.g. steamos-navi33-vkcube-1.csv line
			// 4164 verbatim: "2.45665e-05,4.07058e+07,..."), while the
			// surrounding elapsed timestamps stay perfectly normal (~20ms
			// apart). Diagnosed in the findings log: MangoHud intermittently
			// writes its own ~11.3-hour monotonic uptime into the frametime
			// cell instead of a per-frame delta. The parser flags these via
			// Frame.Corrupt rather than dropping them (Frames stays a
			// faithful parse of the file), and the count must match exactly
			// - not "under some tolerance" - now that detection is rule-based
			// rather than a tuned allowance.
			name := filepath.Base(p)
			want, ok := wantCorruptFrames[name]
			if !ok {
				t.Fatalf("no expected CorruptFrames recorded for %s - add it to wantCorruptFrames", name)
			}
			if got := tr.CorruptFrames; got != want {
				t.Errorf("CorruptFrames = %d, want %d", got, want)
			}
			var actualCorrupt int
			for i, fr := range tr.Frames {
				if fr.Corrupt {
					actualCorrupt++
					t.Logf("frame %d frametime %v ms flagged Corrupt", i, fr.FrametimeMs)
				}
				if i > 0 && fr.TimeMs < tr.Frames[i-1].TimeMs {
					t.Fatalf("frame %d time %v goes backwards", i, fr.TimeMs)
				}
			}
			if actualCorrupt != tr.CorruptFrames {
				t.Fatalf("counted %d Corrupt frames but Trace.CorruptFrames = %d", actualCorrupt, tr.CorruptFrames)
			}

			// ValidFrames must be clean with ZERO tolerance: every corrupt
			// row is now identified by rule, not guessed at by an allowance
			// on how many implausible rows are acceptable.
			for i, fr := range tr.ValidFrames() {
				if fr.Corrupt {
					t.Fatalf("ValidFrames()[%d] is Corrupt", i)
				}
				if fr.FrametimeMs <= 0 || fr.FrametimeMs > 10000 {
					t.Fatalf("ValidFrames()[%d] frametime %v ms is implausible - detection rule missed a corrupt row", i, fr.FrametimeMs)
				}
			}

			if got, want := tr.DurationMs(), 60000.0; !closeTo(got, want, 2000) {
				t.Fatalf("DurationMs() = %v, want ~%v (a 60s capture) - this is the check that catches a unit-conversion error", got, want)
			}
			t.Logf("%s: %d frames (%d corrupt), duration %.1fms", name, len(tr.Frames), tr.CorruptFrames, tr.DurationMs())
		})
	}
}

func closeTo(a, b, tol float64) bool {
	d := a - b
	if d < 0 {
		d = -d
	}
	return d <= tol
}
