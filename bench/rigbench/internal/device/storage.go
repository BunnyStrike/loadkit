package device

import (
	"io/fs"
	"sort"
	"strconv"
	"strings"
)

// Storage capacity, read from sys/block.
//
// WHY THIS IS A SEPARATE MEASURED FIELD rather than a fix to the existing
// `storage` string. That string comes from the operator's own
// ~/.rigbench/devices.json ("512GB NVMe") and is a CLAIM, not a reading. Both
// live on the run record's device block with nothing marking which is which,
// which means anything comparing `storage` to a marketing spec compares a
// claim to itself and reports the agreement as verification. StorageBytes is
// the reading; the string stays exactly what it always was.
//
// UNITS ARE THE WHOLE POINT HERE, AND THEY DIFFER FROM RAM.
//
// RAM is marketed as "16 GB" and sold as 16 GiB of DIMMs, so a kernel figure
// in GiB is directly comparable and the gap that remains is genuine reserved
// memory. Storage is marketed in DECIMAL GB: a "512 GB" drive really does hold
// 512,000,000,000 bytes, which is 476.8 GiB. Report that in GiB beside a
// marketed 512 and the card shows a 35-unit shortfall that is nothing but a
// unit conversion done wrong - the exact false accusation the spec card exists
// to avoid.
//
// So this returns RAW BYTES and takes no view. The comparison converts to the
// unit the marketing actually uses, which for storage is decimal GB. That is
// why the design doc's "one artefact comparator" turned out to be per-field:
// the memory rule and the storage rule are not the same rule.

// sectorBytes is the unit of sys/block/<dev>/size. It is 512 REGARDLESS of the
// device's physical or logical block size - documented stable kernel ABI
// (Documentation/ABI/stable/sysfs-block: "size ... in 512-byte units"). A
// device reporting 4096-byte logical blocks still reports its size here in
// 512-byte sectors, so multiplying by queue/logical_block_size would overstate
// a 4Kn drive by 8x.
const sectorBytes = 512

// virtualPrefixes are block devices that are not physical storage. Their sizes
// are either meaningless (loop, ram, zram) or double-count something already
// counted (dm-, md - device-mapper and RAID sit ON TOP of real devices, so
// summing them with their backing devices reports a machine with twice the
// storage it has).
var virtualPrefixes = []string{"loop", "ram", "zram", "dm-", "md", "sr", "fd", "nbd", "zd"}

// StorageDevice is one physical block device.
type StorageDevice struct {
	Name  string `json:"name"`
	Bytes uint64 `json:"bytes"`
}

// detectStorage sums the capacity of every fixed, physical block device.
//
// REMOVABLE DEVICES ARE EXCLUDED. A USB stick or an SD card in the slot is not
// the machine's storage, and counting it would make the figure depend on what
// happened to be plugged in when the benchmark ran - the same class of error as
// measuring a display port through whatever TV was attached. On a Steam Deck
// the microSD card is exactly this case and is a normal thing to have inserted.
//
// Returns the total and the per-device breakdown; the breakdown is what lets a
// reader see that a 1 TB total is two drives rather than one, which matters
// when it is being compared against a single marketed figure.
func detectStorage(root fs.FS) (total uint64, devices []StorageDevice) {
	entries, err := fs.ReadDir(root, "sys/block")
	if err != nil {
		// No sys/block is not an error: it means this is a fixture, a
		// non-Linux host, or a restricted environment. The caller reports
		// "not detected", never zero bytes.
		return 0, nil
	}
	for _, e := range entries {
		name := e.Name()
		if isVirtualBlockDevice(name) {
			continue
		}
		// removable is 1 for USB/SD/optical. Absent means fixed - some
		// virtual and older devices omit it - so absence is NOT treated as
		// removable, or a real NVMe on a kernel that omitted the file would
		// silently vanish from the total.
		if readTrimmed(root, "sys/block/"+name+"/removable") == "1" {
			continue
		}
		sectors, ok := readUint(root, "sys/block/"+name+"/size")
		if !ok || sectors == 0 {
			continue
		}
		b := sectors * sectorBytes
		devices = append(devices, StorageDevice{Name: name, Bytes: b})
		total += b
	}
	sort.Slice(devices, func(i, j int) bool { return devices[i].Name < devices[j].Name })
	return total, devices
}

func isVirtualBlockDevice(name string) bool {
	for _, p := range virtualPrefixes {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

func readUint(root fs.FS, path string) (uint64, bool) {
	b, err := fs.ReadFile(root, path)
	if err != nil {
		return 0, false
	}
	v, err := strconv.ParseUint(strings.TrimSpace(string(b)), 10, 64)
	if err != nil {
		return 0, false
	}
	return v, true
}
