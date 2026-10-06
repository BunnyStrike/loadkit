extends RefCounted

const Honesty := preload("res://harness/honesty.gd")
const ExitCodes := preload("res://harness/exit_codes.gd")
const MIN_ASSERTIONS := 18

func _honest() -> Dictionary:
	return {
		"method": "forward_plus", "driver": "vulkan",
		"window_mode": DisplayServer.WINDOW_MODE_EXCLUSIVE_FULLSCREEN,
		"window_size": Vector2i(1280, 800), "viewport_size": Vector2i(1280, 800),
		"vsync_mode": DisplayServer.VSYNC_DISABLED, "max_fps": 0, "focused": true,
	}

func _with(key: String, value) -> Dictionary:
	var o := _honest()
	o[key] = value
	return o

func run(t) -> void:
	var req := Vector2i(1280, 800)
	t.begin("honesty: pass")
	t.eq(Honesty.check(req, _honest())["code"], ExitCodes.OK, "honest run passes")

	var cases := [
		[_with("driver", "metal"), ExitCodes.RENDERER, "forward_plus/vulkan"],
		[_with("method", "mobile"), ExitCodes.RENDERER, "forward_plus/vulkan"],
		[_with("window_mode", DisplayServer.WINDOW_MODE_FULLSCREEN), ExitCodes.FULLSCREEN, "exclusive_fullscreen"],
		[_with("focused", false), ExitCodes.FULLSCREEN, "focus"],
		[_with("window_size", Vector2i(3840, 2160)), ExitCodes.RESOLUTION, "requested 1280x800, applied 3840x2160"],
		[_with("viewport_size", Vector2i(640, 400)), ExitCodes.RESOLUTION, "requested 1280x800, applied 640x400"],
		[_with("vsync_mode", DisplayServer.VSYNC_ENABLED), ExitCodes.VSYNC, "vsync"],
		[_with("max_fps", 60), ExitCodes.VSYNC, "max_fps"],
	]
	for c in cases:
		t.begin("honesty: %s" % c[2])
		var v: Dictionary = Honesty.check(req, c[0])
		t.eq(v["code"], c[1], "exit code")
		t.ok(String(v["error"]).contains(c[2]), "error says why (got '%s')" % v["error"])

	t.begin("honesty: renderer is checked first")
	var both := _with("driver", "metal")
	both["window_mode"] = DisplayServer.WINDOW_MODE_WINDOWED
	t.eq(Honesty.check(req, both)["code"], ExitCodes.RENDERER, "renderer beats fullscreen")
