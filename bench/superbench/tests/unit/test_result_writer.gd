extends RefCounted

const ResultWriter := preload("res://harness/result_writer.gd")
const FrameTimer := preload("res://harness/frame_timer.gd")
const MIN_ASSERTIONS := 17

func _meta_values() -> Dictionary:
	return {
		"schema_version": 1, "build_id": "dev", "engine_version": "4.7.2.stable.official.ed1daf0bf",
		"renderer": "forward_plus/vulkan", "preset": "low", "resolution_requested": "1280x800",
		"resolution_applied": "1280x800", "vsync": "disabled", "max_fps": 0,
		"fullscreen": "exclusive_fullscreen", "adapter": {"name": "GPU", "vendor": "V", "api_version": "1.3"},
		"zones": [{"id": "a", "name": "A", "t_start_ms": 0.0, "t_end_ms": 40.0}],
		"warmup_ms": 1234.5, "measured_ms": 50.0, "frame_count": 2,
		"zone_summary": [{"id": "a", "frames": 1, "avg_fps": 62.5}],
	}

func run(t) -> void:
	t.begin("result writer: file name")
	t.eq(ResultWriter.filename({"year": 2026, "month": 9, "day": 22, "hour": 7, "minute": 5, "second": 9}),
		"superbench_20260922T070509Z.csv", "UTC YYYYMMDDTHHMMSSZ")

	t.begin("result writer: meta")
	var meta: Dictionary = ResultWriter.make_meta(_meta_values())
	t.eq(meta.keys(), ResultWriter.META_KEYS, "keys in contract order")
	t.eq(ResultWriter.validate_meta(meta), "", "complete meta validates")
	var partial := _meta_values()
	partial.erase("adapter")
	t.ok(ResultWriter.validate_meta(ResultWriter.make_meta(partial)).contains("adapter"), "missing field named")
	var extra := ResultWriter.make_meta(_meta_values())
	extra["bonus"] = 1
	t.ok(ResultWriter.validate_meta(extra).contains("bonus"), "unknown field named")
	var wrong := ResultWriter.make_meta(_meta_values())
	wrong["schema_version"] = 2
	t.ok(ResultWriter.validate_meta(wrong).contains("schema_version"), "wrong schema_version named")

	t.begin("result writer: render")
	var ft = FrameTimer.new()
	ft.start(0)
	ft.record(16_000, 5.0, "a")
	ft.record(50_000, NAN, "transition")
	var text: String = ResultWriter.render(meta, ft)
	var lines := text.split("\n")
	t.eq(lines.size(), 5, "meta + header + 2 rows + trailing newline")
	t.ok(lines[0].begins_with("# superbench-meta: {"), "line 1 is the meta line")
	var parsed = JSON.parse_string(lines[0].trim_prefix(ResultWriter.META_PREFIX))
	t.ok(parsed is Dictionary, "meta line is valid JSON")
	t.eq(int(parsed["frame_count"]), 2, "meta round-trips")
	t.eq(lines[1], "frame,t_ms,frametime_ms,gpu_ms,zone", "header")
	t.eq(lines[2], "0,16.0000,16.0000,5.0000,a", "row with gpu")
	t.eq(lines[3], "1,50.0000,34.0000,,transition", "row without gpu has an empty field")
	t.eq(lines[4], "", "file ends with a newline")

	t.begin("result writer: atomic write")
	var dir := OS.get_user_data_dir().path_join("superbench-test-%d" % Time.get_ticks_usec())
	DirAccess.make_dir_recursive_absolute(dir)
	t.eq(ResultWriter.write_atomic(dir, "superbench_x.csv", text), "", "write succeeds")
	t.eq(FileAccess.get_file_as_string(dir.path_join("superbench_x.csv")), text, "content intact")
	t.ok(not FileAccess.file_exists(dir.path_join("superbench_x.csv.partial")), "no .partial left behind")
	DirAccess.remove_absolute(dir.path_join("superbench_x.csv"))
	DirAccess.remove_absolute(dir)
