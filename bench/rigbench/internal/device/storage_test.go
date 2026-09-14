package device

import (
	"testing"
	"testing/fstest"
)

// blk builds a sys/block entry. size is in 512-byte sectors, which is the
// documented stable ABI unit REGARDLESS of the device's logical block size.
func blk(root fstest.MapFS, name string, sectors string, removable string) {
	root["sys/block/"+name+"/size"] = &fstest.MapFile{Data: []byte(sectors + "\n")}
	if removable != "" {
		root["sys/block/"+name+"/removable"] = &fstest.MapFile{Data: []byte(removable + "\n")}
	}
}

// A 512 GB drive as the vendor sells it: 512,000,000,000 bytes decimal, which
// is 1,000,000,000 sectors of 512 bytes.
const sectors512GB = "1000000000"

func TestStorageSumsFixedDevices(t *testing.T) {
	root := fstest.MapFS{}
	blk(root, "nvme0n1", sectors512GB, "0")
	total, devs := detectStorage(root)
	if total != 512_000_000_000 {
		t.Errorf("total = %d, want 512000000000", total)
	}
	if len(devs) != 1 || devs[0].Name != "nvme0n1" {
		t.Errorf("devices = %+v", devs)
	}
}

// The unit finding, asserted directly: a drive sold as "512 GB" holds 512
// decimal GB and 476.8 GiB. Reporting it in GiB beside a marketed 512 would
// show a 35-unit shortfall that is nothing but a conversion done wrong.
func TestDecimalGBIsTheMarketingUnitNotGiB(t *testing.T) {
	root := fstest.MapFS{}
	blk(root, "nvme0n1", sectors512GB, "0")
	total, _ := detectStorage(root)

	gb := float64(total) / 1e9
	gib := float64(total) / (1 << 30)
	if gb < 511.9 || gb > 512.1 {
		t.Errorf("decimal GB = %.2f, want ~512 — this is the unit the drive is SOLD in", gb)
	}
	if gib > 477.5 || gib < 476.0 {
		t.Errorf("GiB = %.2f, want ~476.8", gib)
	}
	// The gap a naive GiB comparison would report as a shortfall.
	if gb-gib < 30 {
		t.Errorf("gb-gib = %.2f; the whole point is that this gap is large and is NOT a shortfall", gb-gib)
	}
}

func TestStorageExcludesRemovable(t *testing.T) {
	// A microSD in a Deck's slot is not the machine's storage, and counting it
	// would make the figure depend on what happened to be plugged in.
	root := fstest.MapFS{}
	blk(root, "nvme0n1", sectors512GB, "0")
	blk(root, "mmcblk0", "500000000", "1")
	total, devs := detectStorage(root)
	if total != 512_000_000_000 {
		t.Errorf("total = %d; the removable card must not be counted", total)
	}
	if len(devs) != 1 {
		t.Errorf("devices = %+v, want only the fixed drive", devs)
	}
}

func TestStorageTreatsAbsentRemovableAsFixed(t *testing.T) {
	// Some kernels and devices omit the file. Treating absence as removable
	// would make a real NVMe vanish from the total on those machines.
	root := fstest.MapFS{}
	blk(root, "nvme0n1", sectors512GB, "")
	total, _ := detectStorage(root)
	if total != 512_000_000_000 {
		t.Errorf("total = %d; a device with no removable file is fixed", total)
	}
}

func TestStorageExcludesVirtualDevices(t *testing.T) {
	// loop/ram/zram are meaningless here; dm- and md sit ON TOP of real
	// devices, so summing them with their backing store reports a machine with
	// twice the storage it has.
	root := fstest.MapFS{}
	blk(root, "nvme0n1", sectors512GB, "0")
	for _, name := range []string{"loop0", "ram0", "zram0", "dm-0", "md0", "sr0", "zd0", "nbd0"} {
		blk(root, name, sectors512GB, "0")
	}
	total, devs := detectStorage(root)
	if total != 512_000_000_000 {
		t.Errorf("total = %d, want only the NVMe — got %+v", total, devs)
	}
}

func TestStorageSumsTwoFixedDrives(t *testing.T) {
	root := fstest.MapFS{}
	blk(root, "nvme0n1", sectors512GB, "0")
	blk(root, "sda", "2000000000", "0") // a 1 TB SATA drive
	total, devs := detectStorage(root)
	if total != 512_000_000_000+1_024_000_000_000 {
		t.Errorf("total = %d", total)
	}
	// Sorted, so the breakdown is stable to read and to diff.
	if len(devs) != 2 || devs[0].Name != "nvme0n1" || devs[1].Name != "sda" {
		t.Errorf("devices = %+v, want sorted", devs)
	}
}

func TestStorageAbsentIsZeroNotAnError(t *testing.T) {
	// No sys/block means a fixture, a non-Linux host or a restricted
	// environment. The caller renders "not detected"; it must never render as
	// a machine with no disk.
	total, devs := detectStorage(fstest.MapFS{})
	if total != 0 || devs != nil {
		t.Errorf("total = %d, devs = %+v; want 0/nil", total, devs)
	}
}

func TestStorageIgnoresUnparseableSize(t *testing.T) {
	root := fstest.MapFS{}
	root["sys/block/nvme0n1/size"] = &fstest.MapFile{Data: []byte("not a number\n")}
	blk(root, "sda", sectors512GB, "0")
	total, devs := detectStorage(root)
	if total != 512_000_000_000 || len(devs) != 1 {
		t.Errorf("total = %d, devs = %+v", total, devs)
	}
}

func TestStorageIgnoresZeroSizedDevice(t *testing.T) {
	// An empty card reader reports size 0 and is not a drive.
	root := fstest.MapFS{}
	blk(root, "mmcblk0", "0", "0")
	total, devs := detectStorage(root)
	if total != 0 || len(devs) != 0 {
		t.Errorf("total = %d, devs = %+v", total, devs)
	}
}

// Storage must stay OUT of the device fingerprint: swapping or adding an SSD
// does not make this a different machine, and folding it in would re-identify
// every device the day its disk changed, orphaning every record already filed
// under the old id.
func TestStorageDoesNotChangeTheDeviceID(t *testing.T) {
	bare := fakeRoot()
	withDisk := fakeRoot()
	blk(withDisk, "nvme0n1", sectors512GB, "0")

	a, err := Detect(bare)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Detect(withDisk)
	if err != nil {
		t.Fatal(err)
	}
	if a.ID != b.ID {
		t.Errorf("device id changed when storage appeared: %s -> %s", a.ID, b.ID)
	}
	if a.StorageBytes != 0 {
		t.Errorf("StorageBytes = %d with no sys/block, want 0", a.StorageBytes)
	}
	if b.StorageBytes != 512_000_000_000 {
		t.Errorf("StorageBytes = %d", b.StorageBytes)
	}
}
