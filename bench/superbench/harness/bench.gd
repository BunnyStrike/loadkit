extends Node
## The measuring instrument (spec §4.1). It knows nothing about what is drawn:
## it talks to the scene only through get_zones()/get_lap_ms()/set_time().
## Flow: config -> settings -> settle -> honesty -> warm-up lap -> measured lap
## -> result file -> exit code (CONTRACT.md).

const ExitCodes := preload("res://harness/exit_codes.gd")
const Config := preload("res://harness/config.gd")
const Presets := preload("res://harness/presets.gd")
const Timeline := preload("res://harness/timeline.gd")
const FrameTimer := preload("res://harness/frame_timer.gd")
const ResultWriter := preload("res://harness/result_writer.gd")
const Honesty := preload("res://harness/honesty.gd")

const SCENE_PATH := "res://scenes/flythrough/flythrough.tscn"
const BUILD_ID_PATH := "res://build_id.txt"
const CFG_NAME := "superbench.cfg"
const DIR_ARG := "--superbench-dir="
## Frames for the window mode / swapchain to settle before the honesty check.
const SETTLE_FRAMES := 30
## Warm-up advances the timeline by a fixed step per frame, not by wall clock,
## so every pose renders at least once however long a shader compile stalls.
const WARMUP_STEP_MS := 1000.0 / 30.0
## Warm-up wall-time budget; exceeding it is exit 6.
const WARMUP_BUDGET_MS := 600000.0

enum Phase { SETTLE, WARMUP, MEASURE, DONE }

var _phase := Phase.SETTLE
var _dir := ""
var _cfg := {}
var _scene: Node
var _zones := []
var _lap_ms := 0.0
var _vp_rid: RID
var _settle_left := SETTLE_FRAMES
var _warmup_t := 0.0
var _warmup_start_usec := 0
var _warmup_ms := 0.0
var _frame_t := 0.0
var _frame_zone := ""
var _observed := {}
var _timer = FrameTimer.new()
## Set by _notification; a minimized window never calls frame_post_draw, so the
## honesty check there would never run. _process polls this every frame instead.
var _lost_focus := false

func _notification(what: int) -> void:
	if what == NOTIFICATION_APPLICATION_FOCUS_OUT or what == NOTIFICATION_WM_WINDOW_FOCUS_OUT:
		_lost_focus = true

func _ready() -> void:
	var args := OS.get_cmdline_user_args()
	if not args.has("--benchmark"):
		get_tree().quit(ExitCodes.OK)  # the menu is a consumer-cycle concern
		return
	_dir = _install_dir(args)
	var cfg_path := _dir.path_join(CFG_NAME)
	if not FileAccess.file_exists(cfg_path):
		_fail(ExitCodes.CONFIG, "config: %s not found" % cfg_path)
		return
	_cfg = Config.parse(FileAccess.get_file_as_string(cfg_path))
	if _cfg["code"] != ExitCodes.OK:
		_fail(_cfg["code"], _cfg["error"])
		return
	var preset: Dictionary = Presets.load_preset(_cfg["preset"])
	if preset.is_empty():
		_fail(ExitCodes.INTERNAL, "presets: cannot load preset %s from %s" % [_cfg["preset"], Presets.PATH])
		return

	DisplayServer.window_set_mode(DisplayServer.WINDOW_MODE_EXCLUSIVE_FULLSCREEN)
	DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)
	Engine.max_fps = 0
	var vp := get_viewport()
	Presets.apply(preset, vp)
	var perr: String = Presets.verify(preset, vp)
	if perr != "":
		_fail(ExitCodes.INTERNAL, perr)
		return
	_vp_rid = vp.get_viewport_rid()
	RenderingServer.viewport_set_measure_render_time(_vp_rid, true)

	_scene = load(SCENE_PATH).instantiate()
	add_child(_scene)
	_zones = _scene.get_zones()
	_lap_ms = _scene.get_lap_ms()
	var terr: String = Timeline.validate(_zones, _lap_ms)
	if terr != "":
		_fail(ExitCodes.INTERNAL, "scene: " + terr)
		return
	_scene.set_time(0.0)
	RenderingServer.frame_post_draw.connect(_on_frame_post_draw)

func _process(_delta: float) -> void:
	match _phase:
		Phase.WARMUP:
			if not _still_honest():
				return
			_scene.set_time(_warmup_t)
		Phase.MEASURE:
			if not _still_honest():
				return
			_frame_t = _timer.elapsed_ms(Time.get_ticks_usec())
			_frame_zone = Timeline.zone_at(_zones, _frame_t)
			_scene.set_time(minf(_frame_t, _lap_ms))

func _on_frame_post_draw() -> void:
	var now := Time.get_ticks_usec()
	match _phase:
		Phase.SETTLE:
			_settle_left -= 1
			if _settle_left > 0:
				return
			_observed = Honesty.observe(get_viewport())
			var verdict: Dictionary = Honesty.check(_cfg["resolution"], _observed)
			if verdict["code"] != ExitCodes.OK:
				_fail(verdict["code"], verdict["error"])
				return
			# window_set_mode(EXCLUSIVE_FULLSCREEN) in _ready() itself fires a
			# transient FOCUS_OUT/FOCUS_IN pair as the window is reconfigured;
			# SETTLE_FRAMES exists to ride that out, so clear anything _lost_focus
			# latched during settle before WARMUP starts trusting the flag.
			_lost_focus = false
			_phase = Phase.WARMUP
			_warmup_start_usec = now
			_warmup_t = 0.0
		Phase.WARMUP:
			if not _still_honest():
				return
			_warmup_ms = (now - _warmup_start_usec) / 1000.0
			if _warmup_ms > WARMUP_BUDGET_MS:
				_fail(ExitCodes.WARMUP, "warm-up: over the %.0f ms budget at t=%.0f of %.0f ms" % [WARMUP_BUDGET_MS, _warmup_t, _lap_ms])
				return
			_warmup_t += WARMUP_STEP_MS
			if _warmup_t > _lap_ms:
				_phase = Phase.MEASURE
				_timer.start(now)
		Phase.MEASURE:
			if not _still_honest():
				return
			if _frame_t >= _lap_ms:
				_finish()
				return
			var gpu := RenderingServer.viewport_get_measured_render_time_gpu(_vp_rid)
			_timer.record(now, gpu if gpu > 0.0 else NAN, _frame_zone)

func _finish() -> void:
	var summary: Array = FrameTimer.summarize(_zones, _timer.frametime_ms, _timer.zone)
	for s in summary:
		if s["frames"] == 0:
			_fail(ExitCodes.INTERNAL, "zone %s rendered no measured frames" % s["id"])
			return
	var meta: Dictionary = ResultWriter.make_meta({
		"schema_version": ResultWriter.SCHEMA_VERSION,
		"build_id": _build_id(),
		"engine_version": _engine_version(),
		"renderer": "%s/%s" % [_observed["method"], _observed["driver"]],
		"preset": _cfg["preset"],
		"resolution_requested": _res(_cfg["resolution"]),
		"resolution_applied": _res(_observed["window_size"]),
		"vsync": Honesty.vsync_name(_observed["vsync_mode"]),
		"max_fps": int(_observed["max_fps"]),
		"fullscreen": Honesty.mode_name(_observed["window_mode"]),
		"adapter": {
			"name": RenderingServer.get_video_adapter_name(),
			"vendor": RenderingServer.get_video_adapter_vendor(),
			"api_version": RenderingServer.get_video_adapter_api_version(),
		},
		"zones": _zones,
		"warmup_ms": _warmup_ms,
		"measured_ms": _timer.measured_ms(),
		"frame_count": _timer.count(),
		"zone_summary": summary,
	})
	var merr: String = ResultWriter.validate_meta(meta)
	if merr != "":
		_fail(ExitCodes.INTERNAL, merr)
		return
	var file_name: String = ResultWriter.filename(Time.get_datetime_dict_from_system(true))
	var werr: String = ResultWriter.write_atomic(_dir, file_name, ResultWriter.render(meta, _timer))
	if werr != "":
		_fail(ExitCodes.INTERNAL, "result: " + werr)
		return
	print("superbench: wrote %s (%d frames)" % [_dir.path_join(file_name), _timer.count()])
	_done(ExitCodes.OK)

func _still_honest() -> bool:
	if _lost_focus or DisplayServer.window_get_mode() != DisplayServer.WINDOW_MODE_EXCLUSIVE_FULLSCREEN \
			or not DisplayServer.window_is_focused():
		_fail(ExitCodes.FULLSCREEN, "focus: window lost focus or left exclusive fullscreen mid-lap")
		return false
	return true

## One stderr line, prefixed "superbench: " (CONTRACT.md "Exit codes"); no result file.
func _fail(code: int, msg: String) -> void:
	printerr("superbench: " + msg)
	_done(code)

func _done(code: int) -> void:
	_phase = Phase.DONE
	if RenderingServer.frame_post_draw.is_connected(_on_frame_post_draw):
		RenderingServer.frame_post_draw.disconnect(_on_frame_post_draw)
	get_tree().quit(code)

func _install_dir(args: PackedStringArray) -> String:
	for a in args:
		if a.begins_with(DIR_ARG):
			return a.substr(DIR_ARG.length())
	return OS.get_executable_path().get_base_dir()

func _build_id() -> String:
	if FileAccess.file_exists(BUILD_ID_PATH):
		return FileAccess.get_file_as_string(BUILD_ID_PATH).strip_edges()
	return "dev"

func _engine_version() -> String:
	var v := Engine.get_version_info()
	return "%d.%d.%d.%s.%s.%s" % [v["major"], v["minor"], v["patch"], v["status"], v["build"], String(v["hash"]).substr(0, 9)]

func _res(v: Vector2i) -> String:
	return "%dx%d" % [v.x, v.y]
