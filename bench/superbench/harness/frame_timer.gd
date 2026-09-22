extends RefCounted
## Per-frame timing for the measured lap (spec §5.6). frametime_ms is the CPU
## wall-clock interval between consecutive frame ends; the first measured frame's
## interval runs from start(). gpu_ms is NAN where the driver gave no measurement.

var t_ms := PackedFloat64Array()
var frametime_ms := PackedFloat64Array()
var gpu_ms := PackedFloat64Array()
var zone := PackedStringArray()
var _start_usec := 0
var _last_usec := 0

func start(now_usec: int) -> void:
	_start_usec = now_usec
	_last_usec = now_usec
	t_ms.clear()
	frametime_ms.clear()
	gpu_ms.clear()
	zone.clear()

func record(now_usec: int, gpu: float, zone_id: String) -> void:
	t_ms.append((now_usec - _start_usec) / 1000.0)
	frametime_ms.append((now_usec - _last_usec) / 1000.0)
	gpu_ms.append(gpu)
	zone.append(zone_id)
	_last_usec = now_usec

func elapsed_ms(now_usec: int) -> float:
	return (now_usec - _start_usec) / 1000.0

func count() -> int:
	return t_ms.size()

func measured_ms() -> float:
	return 0.0 if t_ms.is_empty() else t_ms[t_ms.size() - 1]

## [{id, frames, avg_fps}] per declared zone, in order; transitions excluded.
## avg_fps = 1000 * frames / sum(frametime_ms) — the definition rigbench's
## adapter reconciles against (CONTRACT.md "Meta").
static func summarize(zones: Array, frametimes: PackedFloat64Array, labels: PackedStringArray) -> Array:
	var out := []
	for z in zones:
		var n := 0
		var total := 0.0
		for i in labels.size():
			if labels[i] == z["id"]:
				n += 1
				total += frametimes[i]
		out.append({"id": z["id"], "frames": n, "avg_fps": 0.0 if total <= 0.0 else 1000.0 * n / total})
	return out
