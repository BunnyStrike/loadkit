package sensors

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"
)

func TestHwmonReadsPowerAndTemp(t *testing.T) {
	root := fstest.MapFS{
		"sys/class/hwmon/hwmon0/name":           &fstest.MapFile{Data: []byte("amdgpu\n")},
		"sys/class/hwmon/hwmon0/power1_average": &fstest.MapFile{Data: []byte("145000000\n")}, // microwatts
		"sys/class/hwmon/hwmon0/temp1_input":    &fstest.MapFile{Data: []byte("67000\n")},     // millidegrees
	}
	s, err := NewHwmon(root)
	if err != nil {
		t.Fatal(err)
	}
	sample, err := s.Read()
	if err != nil {
		t.Fatal(err)
	}
	if sample.GPUPowerW < 144 || sample.GPUPowerW > 146 {
		t.Errorf("GPUPowerW = %v, want ~145", sample.GPUPowerW)
	}
	if sample.GPUTempC < 66 || sample.GPUTempC > 68 {
		t.Errorf("GPUTempC = %v, want ~67", sample.GPUTempC)
	}
	if s.Name() != "hwmon" {
		t.Errorf("Name() = %q, want hwmon", s.Name())
	}
}

// TestHwmonReadsClockMHz uses values in the range MangoHud actually reported
// on Device A during a real game capture (gpu_core_clock 811-2259 MHz,
// the findings log). freq1_input's unit is UNVERIFIED on real hardware - nobody
// has read it off the box yet - so this test only proves the brief's assumed
// Hz-to-MHz conversion is internally consistent; `rigbench doctor` on the
// real device is what confirms or refutes the divisor.
func TestHwmonReadsClockMHz(t *testing.T) {
	root := fstest.MapFS{
		"sys/class/hwmon/hwmon0/name":           &fstest.MapFile{Data: []byte("amdgpu\n")},
		"sys/class/hwmon/hwmon0/freq1_input":    &fstest.MapFile{Data: []byte("2259000000\n")}, // assumed Hz
		"sys/class/hwmon/hwmon0/power1_average": &fstest.MapFile{Data: []byte("90000000\n")},   // 90W, top of the observed range
		"sys/class/hwmon/hwmon0/temp1_input":    &fstest.MapFile{Data: []byte("69000\n")},      // top of the observed range
	}
	s, err := NewHwmon(root)
	if err != nil {
		t.Fatal(err)
	}
	sample, err := s.Read()
	if err != nil {
		t.Fatal(err)
	}
	if sample.GPUClockMHz < 2258 || sample.GPUClockMHz > 2260 {
		t.Errorf("GPUClockMHz = %v, want ~2259 (assumed Hz/1e6 - unverified on real hardware)", sample.GPUClockMHz)
	}
	if sample.GPUPowerW != 90 {
		t.Errorf("GPUPowerW = %v, want 90", sample.GPUPowerW)
	}
	if sample.GPUTempC != 69 {
		t.Errorf("GPUTempC = %v, want 69", sample.GPUTempC)
	}
}

func TestHwmonWithoutAnyGPUIsAnError(t *testing.T) {
	if _, err := NewHwmon(fstest.MapFS{}); err == nil {
		t.Fatal("NewHwmon() = nil error with no hwmon devices; a missing sensor must be loud")
	}
}

// TestHwmonSkipsNonGPUNodes mirrors the real Device A layout (the findings log):
// several non-GPU hwmon nodes (acpitz, nvme, k10temp, ...) sit alongside the
// one that matters. NewHwmon must find hwmon5/amdgpu and not be fooled by
// earlier-numbered nodes that also expose temp1_input.
func TestHwmonSkipsNonGPUNodes(t *testing.T) {
	root := fstest.MapFS{
		"sys/class/hwmon/hwmon0/name":           &fstest.MapFile{Data: []byte("acpitz\n")},
		"sys/class/hwmon/hwmon0/temp1_input":    &fstest.MapFile{Data: []byte("40000\n")},
		"sys/class/hwmon/hwmon3/name":           &fstest.MapFile{Data: []byte("k10temp\n")},
		"sys/class/hwmon/hwmon3/temp1_input":    &fstest.MapFile{Data: []byte("55000\n")},
		"sys/class/hwmon/hwmon5/name":           &fstest.MapFile{Data: []byte("amdgpu\n")},
		"sys/class/hwmon/hwmon5/power1_average": &fstest.MapFile{Data: []byte("78000000\n")},
		"sys/class/hwmon/hwmon5/temp1_input":    &fstest.MapFile{Data: []byte("58000\n")},
	}
	s, err := NewHwmon(root)
	if err != nil {
		t.Fatal(err)
	}
	sample, err := s.Read()
	if err != nil {
		t.Fatal(err)
	}
	if sample.GPUPowerW != 78 {
		t.Errorf("GPUPowerW = %v, want 78 (from hwmon5/amdgpu, not hwmon0/hwmon3)", sample.GPUPowerW)
	}
	if sample.GPUTempC != 58 {
		t.Errorf("GPUTempC = %v, want 58 (from hwmon5/amdgpu, not hwmon0/hwmon3)", sample.GPUTempC)
	}
}

func TestWallMeterReadsWatts(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"apower": 213.5}`))
	}))
	defer srv.Close()

	sample, err := NewWall(srv.URL).Read()
	if err != nil {
		t.Fatal(err)
	}
	if sample.WallPowerW != 213.5 {
		t.Errorf("WallPowerW = %v, want 213.5", sample.WallPowerW)
	}
}

func TestWallMeterErrorsOnNonOK(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()

	if _, err := NewWall(srv.URL).Read(); err == nil {
		t.Fatal("Read() = nil error on a non-200 response from the wall meter")
	}
}

// TestWallMeterTimesOutOnSlowServer proves the safeguard that keeps an
// unreachable or hung smart plug from stalling a benchmark run: the wall
// source's own HTTP client has a bounded timeout, so Read() always returns
// (with an error) instead of hanging forever. Constructs the unexported wall
// type directly with a short timeout so the test doesn't have to wait out the
// real 2s production timeout.
func TestWallMeterTimesOutOnSlowServer(t *testing.T) {
	block := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-block // never respond within the test
	}))
	// httptest.Server.Close blocks until in-flight handlers return, so the
	// handler above must be unblocked FIRST - defers run LIFO, so close(block)
	// is registered after srv.Close and therefore runs before it.
	defer srv.Close()
	defer close(block)

	w := wall{url: srv.URL, client: &http.Client{Timeout: 50 * time.Millisecond}}

	start := time.Now()
	_, err := w.Read()
	elapsed := time.Since(start)

	if err == nil {
		t.Fatal("Read() = nil error against a server that never responds")
	}
	if elapsed > time.Second {
		t.Errorf("Read() took %v to time out, want well under 1s", elapsed)
	}
}

// PowerSource decides which efficiency figures may be compared (spec §A4).
func TestPowerSourcePrefersWall(t *testing.T) {
	if got := PowerSource([]Source{stub{"hwmon"}, stub{"wall"}}); got != "wall" {
		t.Errorf("PowerSource = %q, want wall", got)
	}
	if got := PowerSource([]Source{stub{"hwmon"}}); got != "gpu-only" {
		t.Errorf("PowerSource = %q, want gpu-only", got)
	}
	if got := PowerSource(nil); got != "none" {
		t.Errorf("PowerSource = %q, want none", got)
	}
}

func TestWriteCSVHasHeader(t *testing.T) {
	var sb strings.Builder
	if err := WriteCSV(&sb, []Sample{{TimeMs: 0, GPUPowerW: 100}}); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(sb.String(), "time_ms,gpu_power_w,") {
		t.Errorf("csv = %q, want a header row first", sb.String())
	}
}

// TestSamplerCollectsSamples is a basic end-to-end check that Start/Stop
// actually samples on an interval and hands back what it collected.
func TestSamplerCollectsSamples(t *testing.T) {
	src := &countingStub{n: "hwmon"}
	src.sample.GPUPowerW = 42

	sp := NewSampler([]Source{src}, 10*time.Millisecond)
	sp.Start()
	time.Sleep(55 * time.Millisecond)
	samples := sp.Stop()

	if len(samples) < 2 {
		t.Fatalf("got %d samples in ~55ms at a 10ms interval, want at least 2", len(samples))
	}
	for _, s := range samples {
		if s.GPUPowerW != 42 {
			t.Errorf("sample.GPUPowerW = %v, want 42", s.GPUPowerW)
		}
	}
}

// TestSamplerStopWithConsistentlyErroringSourceDoesNotDeadlock is the
// scenario called out explicitly for this task: a source that errors on
// every read (e.g. a wall meter that's unplugged) must not stall sampling or
// make Stop() hang. Stop() is run on its own goroutine and raced against a
// generous timeout so a real deadlock fails the test instead of hanging the
// suite forever.
func TestSamplerStopWithConsistentlyErroringSourceDoesNotDeadlock(t *testing.T) {
	sp := NewSampler([]Source{erroringStub{"wall"}}, 5*time.Millisecond)
	sp.Start()
	time.Sleep(30 * time.Millisecond)

	done := make(chan []Sample, 1)
	go func() { done <- sp.Stop() }()

	select {
	case samples := <-done:
		for _, s := range samples {
			if s.WallPowerW != 0 {
				t.Errorf("sample.WallPowerW = %v, want 0 from an always-erroring source", s.WallPowerW)
			}
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Stop() did not return within 2s against a consistently erroring source; deadlock")
	}
}

// TestSamplerStopIsBoundedBySlowSource proves a single slow-but-eventually-
// responding source (the case a hung wall meter's HTTP timeout guards
// against) can only delay Stop() by roughly one Read() call, not forever.
func TestSamplerStopIsBoundedBySlowSource(t *testing.T) {
	const readDelay = 40 * time.Millisecond
	sp := NewSampler([]Source{slowStub{name: "wall", delay: readDelay}}, 5*time.Millisecond)
	sp.Start()
	time.Sleep(15 * time.Millisecond)

	start := time.Now()
	sp.Stop()
	elapsed := time.Since(start)

	if elapsed > 500*time.Millisecond {
		t.Errorf("Stop() took %v with a %v slow source, want it bounded to roughly one Read() call", elapsed, readDelay)
	}
}

// TestSamplerDoubleStopDoesNotPanic guards against a second Stop() call
// (e.g. a deferred cleanup after an explicit Stop() already ran) panicking on
// a double-close of the internal stop channel.
func TestSamplerDoubleStopDoesNotPanic(t *testing.T) {
	sp := NewSampler([]Source{stub{"hwmon"}}, 5*time.Millisecond)
	sp.Start()
	time.Sleep(10 * time.Millisecond)
	sp.Stop()
	sp.Stop() // must not panic
}

func TestMeanWallIgnoresZeroReadings(t *testing.T) {
	samples := []Sample{{WallPowerW: 100}, {WallPowerW: 0}, {WallPowerW: 200}}
	if got := MeanWall(samples); got != 150 {
		t.Errorf("MeanWall = %v, want 150 (zero readings excluded)", got)
	}
	if got := MeanWall(nil); got != 0 {
		t.Errorf("MeanWall(nil) = %v, want 0", got)
	}
}

type stub struct{ n string }

func (s stub) Name() string          { return s.n }
func (s stub) Read() (Sample, error) { return Sample{}, nil }

type erroringStub struct{ n string }

func (s erroringStub) Name() string          { return s.n }
func (s erroringStub) Read() (Sample, error) { return Sample{}, errAlways }

var errAlways = &staticErr{"stub source always errors"}

type staticErr struct{ msg string }

func (e *staticErr) Error() string { return e.msg }

type countingStub struct {
	n      string
	sample Sample
	calls  int32
}

func (s *countingStub) Name() string { return s.n }
func (s *countingStub) Read() (Sample, error) {
	atomic.AddInt32(&s.calls, 1)
	return s.sample, nil
}

type slowStub struct {
	name  string
	delay time.Duration
}

func (s slowStub) Name() string { return s.name }
func (s slowStub) Read() (Sample, error) {
	time.Sleep(s.delay)
	return Sample{}, nil
}
