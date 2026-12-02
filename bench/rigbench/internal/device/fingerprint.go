// Package device establishes hardware identity. The fingerprint deliberately
// excludes anything OS-specific (kernel, driver, hostname) so the same
// physical machine fingerprints identically under Linux and Windows - that is
// what makes a dual-boot box one device with two platforms (spec §A1).
//
// Every value that feeds the fingerprint must be readable by a Windows
// implementation too, or Task 18's "reboot into the other OS, assert one
// device_id / two platform_ids" check fails and every bundle collected before
// that discovery is worthless. Concretely:
//
//   - board_vendor / board_name / sys_vendor / product_name are DMI (SMBIOS)
//     firmware strings. Linux exposes them at /sys/class/dmi/id/*; Windows
//     exposes the identical firmware values through CIM/WMI
//     (Win32_BaseBoard.Manufacturer/.Product, Win32_ComputerSystemProduct.Name).
//     Same bytes, different API.
//   - The GPU PCI vendor:device id (e.g. "1002:7481") is likewise firmware/bus
//     data. Linux exposes it directly, per PCI device, at
//     /sys/bus/pci/devices/<addr>/{vendor,device} (hex strings like "0x1002"
//     and "0x7481"); Windows reads the identical pair out of a device's
//     PNPDeviceID ("PCI\VEN_1002&DEV_7481&..."). Both are literal
//     firmware/bus data with no formatting layer in between - unlike parsing
//     `lspci` output, there is no vendor-prose database, punctuation, or
//     "(rev xx)" suffix to normalize away. See enumerateGPUs.
//   - hostname is NEVER read here. SteamOS sets it to "steamdeck" on every
//     device regardless of model (confirmed on the Device A fixture,
//     the findings log), so it carries zero discriminating information and would
//     silently collide unrelated hardware.
//   - kernel version, driver strings, and anything else that only exists on
//     one OS belongs in platform.Info, not here.
package device

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"sort"
	"strconv"
	"strings"
)

// Info is a device's hardware identity.
type Info struct {
	CPUModel string `json:"cpu_model"`
	// CPULogicalCount is the count of LOGICAL processors (hyperthreads/SMT
	// included), taken from the number of "processor" entries in
	// /proc/cpuinfo - NOT physical cores (that's /proc/cpuinfo's separate
	// "cpu cores" field, which the Steam Machine fixture reports as 6 against
	// 12 logical). The name carries the unit deliberately: a Windows
	// implementation MUST read Win32_Processor.NumberOfLogicalProcessors to
	// match, never NumberOfCores, or the fingerprint diverges on every
	// SMT/hyperthreaded machine.
	CPULogicalCount int    `json:"cpu_logical_count"`
	BoardVendor     string `json:"board_vendor"`
	BoardName       string `json:"board_name"`
	// SysVendor and ProductName are DMI type-1 (system) fields, distinct from
	// the type-2 (baseboard) BoardVendor/BoardName above. On a self-branded
	// board (most desktops) they duplicate the board fields; on an OEM/laptop/
	// console system such as the Steam Machine fixture, the system-level
	// identity is often the meaningful one. Both feed the fingerprint - see
	// fingerprint() for the reasoning on why ProductFamily does not.
	SysVendor     string `json:"sys_vendor"`
	ProductName   string `json:"product_name"`
	ProductFamily string `json:"product_family"`
	// GPUs is the sorted, de-duplicated set of normalized "vvvv:dddd" PCI
	// vendor:device ids for every display-class PCI device found under
	// /sys/bus/pci/devices (see enumerateGPUs). Unlike the DMI/CPU fields
	// above, there is no separate raw-for-display form here - the sysfs
	// vendor/device files are already bare hex ids with no vendor prose to
	// strip, so the id IS the display form.
	GPUs     []string `json:"gpus"`
	RAMBytes uint64   `json:"ram_bytes"`
	// StorageBytes is the summed capacity of every FIXED, physical block
	// device (see storage.go). Zero means not detected - no sys/block, a
	// fixture, or a non-Linux host - and callers must render that as "not
	// measured" rather than as a machine with no disk.
	//
	// It is deliberately NOT part of the fingerprint: swapping or adding an
	// SSD does not make this a different machine, and folding it in would
	// silently re-identify every device the day its disk changed, orphaning
	// every record already filed under the old id.
	StorageBytes uint64          `json:"storage_bytes"`
	StorageDevs  []StorageDevice `json:"storage_devices,omitempty"`
	ID           string          `json:"id"`
}

// Detect reads hardware identity from a filesystem root. Pass os.DirFS("/") in
// production; tests pass a fixture FS.
func Detect(root fs.FS) (Info, error) {
	var i Info

	if b, err := fs.ReadFile(root, "proc/cpuinfo"); err == nil {
		i.CPUModel, i.CPULogicalCount = parseCPUInfo(string(b))
	}
	if b, err := fs.ReadFile(root, "proc/meminfo"); err == nil {
		i.RAMBytes = parseMemTotal(string(b))
	}
	i.BoardVendor = readTrimmed(root, "sys/class/dmi/id/board_vendor")
	i.BoardName = readTrimmed(root, "sys/class/dmi/id/board_name")
	i.SysVendor = readTrimmed(root, "sys/class/dmi/id/sys_vendor")
	i.ProductName = readTrimmed(root, "sys/class/dmi/id/product_name")
	i.ProductFamily = readTrimmed(root, "sys/class/dmi/id/product_family")
	i.GPUs = enumerateGPUs(root)
	i.StorageBytes, i.StorageDevs = detectStorage(root)

	i.ID = fingerprint(i)
	if i.CPUModel == "" && i.BoardName == "" {
		return i, fmt.Errorf("device: no identifying hardware found")
	}
	// A machine with zero display-class PCI devices almost never means "this
	// machine genuinely has no GPU" - rigbench only targets gaming rigs, and
	// even the cheapest of those has an integrated or discrete GPU on the PCI
	// bus. In practice an empty result means /sys/bus/pci/devices could not
	// be read (wrong root, sandboxed/restricted environment, a fixture that
	// forgot the GPU). Silently proceeding would produce a device id missing
	// the exact field that discriminates two otherwise-identical machines
	// with different graphics cards (see the package doc comment) - so this
	// fails loudly instead, the same way the CPU/board check above does.
	if len(i.GPUs) == 0 {
		return i, fmt.Errorf("device: no GPU found (looked for a class 0x03 display controller under sys/bus/pci/devices)")
	}
	return i, nil
}

// parseCPUInfo returns the CPU model string and the LOGICAL processor count
// (one "processor" entry per hardware thread, e.g. 12 on a 6-core/2-thread
// part) - not the physical core count exposed separately by /proc/cpuinfo's
// "cpu cores" field. See the CPULogicalCount doc comment on Info.
func parseCPUInfo(s string) (model string, logicalCount int) {
	sc := bufio.NewScanner(strings.NewReader(s))
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "model name") {
			if _, v, ok := strings.Cut(line, ":"); ok {
				model = strings.TrimSpace(v)
			}
		}
		if strings.HasPrefix(line, "processor") {
			logicalCount++
		}
	}
	return model, logicalCount
}

// normalizeCPUModel collapses the whitespace variation between how Linux and
// Windows each expose the CPUID brand string. Both ultimately read the same
// space-padded firmware string, but trim/collapse it differently (a Windows
// CPU name can carry doubled internal spaces where the padding fell). This is
// applied only at hash time in fingerprint(), never to the stored
// Info.CPUModel.
func normalizeCPUModel(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func parseMemTotal(s string) uint64 {
	sc := bufio.NewScanner(strings.NewReader(s))
	for sc.Scan() {
		if !strings.HasPrefix(sc.Text(), "MemTotal:") {
			continue
		}
		fields := strings.Fields(sc.Text())
		if len(fields) < 2 {
			return 0
		}
		kb, err := strconv.ParseUint(fields[1], 10, 64)
		if err != nil {
			return 0
		}
		return kb * 1024
	}
	return 0
}

// gpuClassPrefix is the leading byte of a PCI class code that identifies a
// "Display controller" device (PCI class 0x03: VGA-compatible, XGA, 3D, or
// other display controller subclasses). Read from each device's `class` file
// under /sys/bus/pci/devices, e.g. "0x030000" for a VGA compatible
// controller - the exact value the Steam Machine fixture's GPU reports
// (the findings log).
const gpuClassPrefix = "0x03"

// enumerateGPUs walks /sys/bus/pci/devices - one subdirectory per PCI device,
// named by bus address (e.g. "0000:03:00.0"), not by role - and returns the
// sorted, de-duplicated "vvvv:dddd" PCI vendor:device id of every device
// whose `class` file marks it as a display controller (gpuClassPrefix).
//
// This is deliberately not "run lspci and parse it": reading vendor/device
// straight out of sysfs needs no external command, no pci.ids vendor-name
// database, and produces the bare hex id directly - the exact "GPU PCI ids"
// value the fingerprint hashes (see fingerprint's doc comment) and the exact
// pair a Windows implementation reconstructs from a device's PNPDeviceID
// ("PCI\VEN_1002&DEV_7481&...").
//
// Devices are keyed by vendor:device id, not by bus address: a GPU moved to
// a different PCI slot (different subdirectory name) must still fingerprint
// identically, since the slot is not part of the device's identity.
func enumerateGPUs(root fs.FS) []string {
	entries, err := fs.ReadDir(root, "sys/bus/pci/devices")
	if err != nil {
		return nil
	}
	seen := map[string]bool{}
	var ids []string
	for _, e := range entries {
		dir := "sys/bus/pci/devices/" + e.Name()
		class := readTrimmed(root, dir+"/class")
		if !strings.HasPrefix(class, gpuClassPrefix) {
			continue
		}
		vendor := normalizePCIHex(readTrimmed(root, dir+"/vendor"))
		device := normalizePCIHex(readTrimmed(root, dir+"/device"))
		if vendor == "" || device == "" {
			continue
		}
		id := vendor + ":" + device
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	return ids
}

// normalizePCIHex strips sysfs's "0x" prefix and lowercases a PCI
// vendor/device hex string, e.g. "0x1002" -> "1002".
func normalizePCIHex(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	return strings.TrimPrefix(s, "0x")
}

func readTrimmed(root fs.FS, path string) string {
	b, err := fs.ReadFile(root, path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// fingerprint hashes a canonical description of the device. RAM is rounded to
// the nearest 4 GiB granule (roundRAMGiB) so the gap between Linux's
// firmware-reserve-adjusted MemTotal and Windows's installed-capacity figure
// does not mint a new device.
//
// Field selection, and why:
//
//   - CPUModel (whitespace-normalized, see normalizeCPUModel), CPULogicalCount,
//     BoardVendor, BoardName, RAMBytes(rounded, see roundRAMGiB): the brief's
//     original set. Kept. CPULogicalCount is LOGICAL processors, not physical
//     cores - a Windows implementation matching this field MUST read
//     Win32_Processor.NumberOfLogicalProcessors, never NumberOfCores (which
//     would read 6 against this fixture's 12 and diverge the fingerprint).
//   - SysVendor, ProductName: added. These are DMI type-1 system fields,
//     distinct from the type-2 baseboard fields above, and Windows-readable
//     via the exact CIM property the task brief names
//     (Win32_ComputerSystemProduct.Name). On a self-built desktop they
//     usually equal BoardVendor/BoardName and add nothing but redundancy; on
//     an OEM machine, laptop, or console - the Steam Machine fixture is
//     exactly this case (sys_vendor/product_name both "Valve"/"Fremont",
//     matching board_vendor/board_name here, but not guaranteed to on other
//     OEM hardware where the motherboard is a generic/rebranded part) - the
//     system-level identity is the one that actually names the product.
//     Including both costs nothing when they're redundant and adds real
//     discriminating power when they're not.
//   - ProductFamily: deliberately EXCLUDED. On this fixture it reads
//     "HawkPoint", which is the AMD APU/chipset codename - information
//     already present in CPUModel ("AMD Custom CPU 1772" identifies the same
//     silicon generation). Adding it buys no extra discriminating power over
//     two genuinely different physical units, but a BIOS/AGESA update that
//     reclassifies or reformats the family string on the SAME physical board
//     would mint a spurious "new device" for zero benefit. Pure downside.
//   - GPU PCI ids (enumerateGPUs): see that function's doc comment. i.GPUs is
//     already the normalized, sorted, de-duplicated id list by the time it
//     reaches here, so it is joined directly - no lspci prose to strip.
func fingerprint(i Info) string {
	canon := strings.Join([]string{
		normalizeCPUModel(i.CPUModel),
		// CPULogicalCount: LOGICAL processors, not physical cores - see the
		// field's doc comment and the field-selection note above. A future
		// Windows implementation must match it with
		// Win32_Processor.NumberOfLogicalProcessors, never NumberOfCores.
		strconv.Itoa(i.CPULogicalCount),
		i.BoardVendor,
		i.BoardName,
		i.SysVendor,
		i.ProductName,
		strings.Join(i.GPUs, "|"),
		strconv.FormatUint(roundRAMGiB(i.RAMBytes), 10),
	}, "\n")
	sum := sha256.Sum256([]byte(canon))
	return hex.EncodeToString(sum[:])[:16]
}

// ramGranuleGiB is the rounding granule for roundRAMGiB, in GiB.
//
// Why 4, not 1: Linux's /proc/meminfo MemTotal reports USABLE memory -
// firmware has already carved out its own reserve before the kernel ever
// sees it - while a Windows implementation reading installed capacity
// reports the nominal, full figure. On the Steam Machine fixture this gap
// alone is enough to flip a 1 GiB-floor computation to a different integer
// (16236024 kB usable = 16,625,688,576 bytes floors to 15 GiB; the machine
// has 16 GiB installed), which mints a second device_id for hardware that
// rebooted into a different OS, not different hardware. A 4 GiB granule is
// coarse enough to absorb that firmware reserve AND a shared/integrated-GPU
// memory carve-out
// (commonly 1-4 GiB on APU platforms like this fixture's), while still
// separating every real-world configuration a factor of 4 GiB apart - 8, 16,
// 24, 32, 64 GiB all land on distinct values. Do not shrink this without
// re-reading this reasoning: it is sized to the actual measured gap, not
// picked for round-number appeal.
const ramGranuleGiB = 4

// roundRAMGiB rounds bytes to the nearest ramGranuleGiB-GiB granule (half
// rounds up) and returns the result in units of ramGranuleGiB GiB - i.e. the
// hashed value is a granule COUNT, not a byte quantity, so two byte totals
// that round to the same granule always hash identically regardless of which
// side of the granule boundary they fall on.
func roundRAMGiB(bytes uint64) uint64 {
	const granuleBytes = uint64(ramGranuleGiB) << 30
	return (bytes + granuleBytes/2) / granuleBytes
}
