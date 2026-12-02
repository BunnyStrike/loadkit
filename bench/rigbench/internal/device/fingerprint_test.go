package device

import (
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
)

// fakeRoot's GPU lives at sys/bus/pci/devices/0000:03:00.0 - a display-class
// (0x03) PCI device with vendor:device 1002:7481, the same identity the real
// Steam Machine fixture reports (the findings log). Detect now requires at least
// one GPU-class device to succeed (see the "no GPU found" guard in Detect),
// so every test that expects a plain successful Detect needs one present.
func fakeRoot() fstest.MapFS {
	return fstest.MapFS{
		"proc/cpuinfo": &fstest.MapFile{Data: []byte(
			"processor\t: 0\nmodel name\t: AMD Ryzen 7 7800X3D 8-Core Processor\n" +
				"processor\t: 1\nmodel name\t: AMD Ryzen 7 7800X3D 8-Core Processor\n")},
		"proc/meminfo":                            &fstest.MapFile{Data: []byte("MemTotal:       32768000 kB\n")},
		"sys/class/dmi/id/board_vendor":           &fstest.MapFile{Data: []byte("ASRock\n")},
		"sys/class/dmi/id/board_name":             &fstest.MapFile{Data: []byte("B650I\n")},
		"sys/bus/pci/devices/0000:03:00.0/class":  &fstest.MapFile{Data: []byte("0x030000\n")},
		"sys/bus/pci/devices/0000:03:00.0/vendor": &fstest.MapFile{Data: []byte("0x1002\n")},
		"sys/bus/pci/devices/0000:03:00.0/device": &fstest.MapFile{Data: []byte("0x7481\n")},
	}
}

func TestDetectReadsHardware(t *testing.T) {
	info, err := Detect(fakeRoot())
	if err != nil {
		t.Fatal(err)
	}
	if info.CPUModel != "AMD Ryzen 7 7800X3D 8-Core Processor" {
		t.Errorf("CPUModel = %q", info.CPUModel)
	}
	if info.CPULogicalCount != 2 {
		t.Errorf("CPULogicalCount = %d, want 2 (two processor entries in the fixture)", info.CPULogicalCount)
	}
	if info.BoardVendor != "ASRock" || info.BoardName != "B650I" {
		t.Errorf("board = %q/%q", info.BoardVendor, info.BoardName)
	}
	if len(info.GPUs) == 0 {
		t.Error("GPUs empty despite a display-class PCI device in the fixture")
	}
	if info.ID == "" {
		t.Fatal("ID empty")
	}
}

// TestIDIsStableAndSpecific is the property the whole data model rests on:
// the same hardware must fingerprint identically under a different OS, and
// different hardware must not collide.
func TestIDIsStableAndSpecific(t *testing.T) {
	a, _ := Detect(fakeRoot())
	b, _ := Detect(fakeRoot())
	if a.ID != b.ID {
		t.Fatalf("same hardware produced different ids: %s vs %s", a.ID, b.ID)
	}

	other := fakeRoot()
	other["sys/class/dmi/id/board_name"] = &fstest.MapFile{Data: []byte("X670E\n")}
	c, _ := Detect(other)
	if c.ID == a.ID {
		t.Fatal("different board produced the same id")
	}
}

// TestGPUFingerprintUsesNormalizedPCIID verifies the fingerprint hashes the
// PCI vendor:device id read from sysfs, keyed by that id and not by which PCI
// slot the device happens to sit in, and that a non-display-class PCI device
// (present but not a GPU) is excluded entirely. A GPU moved to a different
// slot must fingerprint identically; a genuinely different GPU id must not.
func TestGPUFingerprintUsesNormalizedPCIID(t *testing.T) {
	base := fakeRoot() // GPU at 0000:03:00.0, class 0x030000, 1002:7481
	a, err := Detect(base)
	if err != nil {
		t.Fatal(err)
	}
	if len(a.GPUs) != 1 || a.GPUs[0] != "1002:7481" {
		t.Fatalf("GPUs = %v, want [1002:7481]", a.GPUs)
	}

	// Same vendor:device at a different PCI bus address/slot must
	// fingerprint identically - the id, not the slot, is the identity.
	movedSlot := fakeRoot()
	delete(movedSlot, "sys/bus/pci/devices/0000:03:00.0/class")
	delete(movedSlot, "sys/bus/pci/devices/0000:03:00.0/vendor")
	delete(movedSlot, "sys/bus/pci/devices/0000:03:00.0/device")
	movedSlot["sys/bus/pci/devices/0000:0a:00.0/class"] = &fstest.MapFile{Data: []byte("0x030000\n")}
	movedSlot["sys/bus/pci/devices/0000:0a:00.0/vendor"] = &fstest.MapFile{Data: []byte("0x1002\n")}
	movedSlot["sys/bus/pci/devices/0000:0a:00.0/device"] = &fstest.MapFile{Data: []byte("0x7481\n")}
	b, err := Detect(movedSlot)
	if err != nil {
		t.Fatal(err)
	}
	if a.ID != b.ID {
		t.Fatalf("same GPU id at a different PCI slot produced a different fingerprint: %s vs %s", a.ID, b.ID)
	}

	// A non-display-class PCI device (e.g. a SATA controller, class 0x01xxxx)
	// must be excluded even though it has its own vendor/device files, and
	// must not perturb the fingerprint.
	withExtraDevice := fakeRoot()
	withExtraDevice["sys/bus/pci/devices/0000:00:1f.2/class"] = &fstest.MapFile{Data: []byte("0x010601\n")}
	withExtraDevice["sys/bus/pci/devices/0000:00:1f.2/vendor"] = &fstest.MapFile{Data: []byte("0x8086\n")}
	withExtraDevice["sys/bus/pci/devices/0000:00:1f.2/device"] = &fstest.MapFile{Data: []byte("0x2822\n")}
	c, err := Detect(withExtraDevice)
	if err != nil {
		t.Fatal(err)
	}
	if c.ID != a.ID {
		t.Fatalf("a non-display-class PCI device changed the fingerprint: %s vs %s", a.ID, c.ID)
	}

	differentGPU := fakeRoot()
	differentGPU["sys/bus/pci/devices/0000:03:00.0/vendor"] = &fstest.MapFile{Data: []byte("0x10de\n")}
	differentGPU["sys/bus/pci/devices/0000:03:00.0/device"] = &fstest.MapFile{Data: []byte("0x2684\n")}
	d, err := Detect(differentGPU)
	if err != nil {
		t.Fatal(err)
	}
	if d.ID == a.ID {
		t.Fatal("a different GPU PCI id produced the same fingerprint")
	}
}

// TestNoGPUIsAnError is the regression guard for the defect where the GPU
// silently never entered the fingerprint: Detect must fail loudly, not
// return a "successful" Info with an empty GPU list, when no display-class
// PCI device is found. Two machines with identical CPU/board/RAM but
// different graphics cards must never collide on the same device id, and a
// silent empty GPUs field is how that would happen unnoticed.
func TestNoGPUIsAnError(t *testing.T) {
	root := fakeRoot()
	delete(root, "sys/bus/pci/devices/0000:03:00.0/class")
	delete(root, "sys/bus/pci/devices/0000:03:00.0/vendor")
	delete(root, "sys/bus/pci/devices/0000:03:00.0/device")

	if _, err := Detect(root); err == nil {
		t.Fatal("Detect with no GPU-class PCI device found returned no error; " +
			"it must not silently produce a device id missing the field that discriminates otherwise-identical hardware")
	}
}

// TestRAMRoundingCrossOSMatch is the regression guard for the whole cross-OS
// property (see fingerprint.go's roundRAMGiB doc comment): Linux's
// /proc/meminfo MemTotal reports USABLE memory after firmware reserve, while
// Windows reports installed capacity. The real Steam Machine fixture reads
// 16236024 kB usable against a nominal 16 GiB installed - under the old
// floor-to-1-GiB scheme those hash to 15 vs 16 GiB and mint two device ids
// for what a Task 18 reboot proves is one machine. They must hash
// identically, all else equal.
func TestRAMRoundingCrossOSMatch(t *testing.T) {
	base := Info{
		CPUModel:        "AMD Custom CPU 1772",
		CPULogicalCount: 12,
		BoardVendor:     "Valve",
		BoardName:       "Fremont",
	}

	linuxUsable := base
	linuxUsable.RAMBytes = 16236024 * 1024 // real Steam Machine fixture: /proc/meminfo MemTotal in bytes

	windowsInstalled := base
	windowsInstalled.RAMBytes = 16 << 30 // clean 16 GiB, as Windows reports nominal installed capacity

	if got, want := fingerprint(linuxUsable), fingerprint(windowsInstalled); got != want {
		t.Fatalf("Linux-usable (%d bytes) and Windows-installed (%d bytes) RAM readings for the same 16 GiB machine produced different fingerprints: %s vs %s",
			linuxUsable.RAMBytes, windowsInstalled.RAMBytes, got, want)
	}
}

// TestCPUModelWhitespaceNormalized covers defect 3: both OSes ultimately read
// the same space-padded CPUID brand string but trim/collapse it differently.
// A padded/double-spaced reading of a model string must hash the same as its
// clean form.
func TestCPUModelWhitespaceNormalized(t *testing.T) {
	base := Info{
		CPUModel:        "AMD Ryzen 7 7800X3D 8-Core Processor",
		CPULogicalCount: 16,
		BoardVendor:     "ASRock",
		BoardName:       "B650I",
		RAMBytes:        32 << 30,
	}

	padded := base
	padded.CPUModel = "  AMD  Ryzen 7   7800X3D  8-Core  Processor  "

	if got, want := fingerprint(padded), fingerprint(base); got != want {
		t.Fatalf("padded/double-spaced CPU model produced a different fingerprint than the clean form: %s vs %s", got, want)
	}
}

// TestRealFixtures is the regression guard for the empty-GPU defect: it runs
// Detect over the committed real-root-shaped fixture the same way production
// runs it (os.DirFS(dir), no invented filenames like "lspci-gpu.txt") and
// requires GPUs to be non-empty. Before the fix, Detect read "lspci-gpu.txt"
// - a filename that existed only in the fixture, never on a real root - so
// this test passed for the wrong reason (the fixture matched the bug, not
// reality). It now fails loudly if GPUs comes back empty, which is exactly
// what happened silently on the real device.
func TestRealFixtures(t *testing.T) {
	dirs, _ := filepath.Glob("../../testdata/sysfs/*")
	if len(dirs) == 0 {
		t.Skip("no real fixtures committed yet - Task 11 step 1 must land first")
	}
	for _, d := range dirs {
		t.Run(filepath.Base(d), func(t *testing.T) {
			info, err := Detect(os.DirFS(d))
			if err != nil {
				t.Fatalf("Detect(%s) = %v", d, err)
			}
			if info.CPUModel == "" {
				t.Error("CPUModel empty on a real capture")
			}
			if info.CPULogicalCount == 0 {
				t.Error("CPULogicalCount zero on a real capture")
			}
			if info.RAMBytes == 0 {
				t.Error("RAMBytes zero on a real capture")
			}
			if len(info.GPUs) == 0 {
				t.Error("GPUs empty on a real capture")
			}
		})
	}
}
