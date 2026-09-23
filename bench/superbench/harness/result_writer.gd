extends RefCounted
## Result file (CONTRACT.md "Output"/"Meta"): line 1 "# superbench-meta: {json}",
## line 2 the CSV header, then one row per measured frame. Written to a .partial
## file then renamed, so a reader globbing superbench_*.csv never sees half a file.

const SCHEMA_VERSION := 1
const META_PREFIX := "# superbench-meta: "
const HEADER := "frame,t_ms,frametime_ms,gpu_ms,zone"
const META_KEYS := [
	"schema_version", "build_id", "engine_version", "renderer", "preset",
	"resolution_requested", "resolution_applied", "vsync", "max_fps", "fullscreen",
	"adapter", "zones", "warmup_ms", "measured_ms", "frame_count", "zone_summary",
]

static func filename(utc: Dictionary) -> String:
	return "superbench_%04d%02d%02dT%02d%02d%02dZ.csv" % [
		utc["year"], utc["month"], utc["day"], utc["hour"], utc["minute"], utc["second"]]

## Orders values by META_KEYS; a key absent from values becomes null (validate_meta rejects it).
static func make_meta(values: Dictionary) -> Dictionary:
	var out := {}
	for k in META_KEYS:
		out[k] = values.get(k)
	for k in values:
		if not out.has(k):
			out[k] = values[k]
	return out

static func validate_meta(meta: Dictionary) -> String:
	for k in META_KEYS:
		if meta.get(k) == null:
			return "meta missing %s" % k
	for k in meta:
		if not META_KEYS.has(k):
			return "meta has unknown field %s" % k
	if int(meta["schema_version"]) != SCHEMA_VERSION:
		return "meta schema_version %s, want %d" % [meta["schema_version"], SCHEMA_VERSION]
	return ""

static func render(meta: Dictionary, timer) -> String:
	var lines := PackedStringArray()
	lines.append(META_PREFIX + JSON.stringify(meta))
	lines.append(HEADER)
	for i in timer.count():
		var gpu: float = timer.gpu_ms[i]
		lines.append("%d,%.4f,%.4f,%s,%s" % [i, timer.t_ms[i], timer.frametime_ms[i],
			"" if is_nan(gpu) else "%.4f" % gpu, timer.zone[i]])
	return "\n".join(lines) + "\n"

static func write_atomic(dir: String, file_name: String, text: String) -> String:
	var final_path := dir.path_join(file_name)
	var tmp := final_path + ".partial"
	var f := FileAccess.open(tmp, FileAccess.WRITE)
	if f == null:
		return "cannot write %s: %s" % [tmp, error_string(FileAccess.get_open_error())]
	f.store_string(text)
	f.close()
	var err := DirAccess.rename_absolute(tmp, final_path)
	if err != OK:
		DirAccess.remove_absolute(tmp)
		return "cannot rename %s -> %s: %s" % [tmp, final_path, error_string(err)]
	return ""
