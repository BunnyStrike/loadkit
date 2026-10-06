extends RefCounted
## Honesty checks (CONTRACT.md "Exit codes"). check() is a pure verdict over
## observed facts so it is unit-testable headless; observe() reads the live values.
## Order: renderer (7), fullscreen/focus (4), resolution (3), vsync/cap (5).

const ExitCodes := preload("res://harness/exit_codes.gd")
const RENDER_METHOD := "forward_plus"
const RENDER_DRIVER := "vulkan"

static func check(requested: Vector2i, o: Dictionary) -> Dictionary:
	if o["method"] != RENDER_METHOD or o["driver"] != RENDER_DRIVER:
		return _v(ExitCodes.RENDERER, "renderer: need %s/%s, got %s/%s" % [RENDER_METHOD, RENDER_DRIVER, o["method"], o["driver"]])
	if o["window_mode"] != DisplayServer.WINDOW_MODE_EXCLUSIVE_FULLSCREEN:
		return _v(ExitCodes.FULLSCREEN, "fullscreen: window is %s, need exclusive_fullscreen" % mode_name(o["window_mode"]))
	if not o["focused"]:
		return _v(ExitCodes.FULLSCREEN, "focus: window is not focused")
	var applied: Vector2i = o["window_size"] if o["window_size"] != requested else o["viewport_size"]
	if applied != requested:
		return _v(ExitCodes.RESOLUTION, "resolution not applied: requested %dx%d, applied %dx%d" % [requested.x, requested.y, applied.x, applied.y])
	if o["vsync_mode"] != DisplayServer.VSYNC_DISABLED:
		return _v(ExitCodes.VSYNC, "vsync: mode is %s, need disabled" % vsync_name(o["vsync_mode"]))
	if int(o["max_fps"]) != 0:
		return _v(ExitCodes.VSYNC, "frame cap: max_fps is %d, need 0" % o["max_fps"])
	return _v(ExitCodes.OK, "")

static func observe(viewport: Viewport) -> Dictionary:
	return {
		"method": RenderingServer.get_current_rendering_method(),
		"driver": RenderingServer.get_current_rendering_driver_name(),
		"window_mode": DisplayServer.window_get_mode(),
		"window_size": DisplayServer.window_get_size(),
		"viewport_size": Vector2i(viewport.get_visible_rect().size),
		"vsync_mode": DisplayServer.window_get_vsync_mode(),
		"max_fps": Engine.max_fps,
		"focused": DisplayServer.window_is_focused(),
	}

static func mode_name(mode: int) -> String:
	match mode:
		DisplayServer.WINDOW_MODE_WINDOWED: return "windowed"
		DisplayServer.WINDOW_MODE_MINIMIZED: return "minimized"
		DisplayServer.WINDOW_MODE_MAXIMIZED: return "maximized"
		DisplayServer.WINDOW_MODE_FULLSCREEN: return "fullscreen"
		DisplayServer.WINDOW_MODE_EXCLUSIVE_FULLSCREEN: return "exclusive_fullscreen"
	return "unknown(%d)" % mode

static func vsync_name(mode: int) -> String:
	match mode:
		DisplayServer.VSYNC_DISABLED: return "disabled"
		DisplayServer.VSYNC_ENABLED: return "enabled"
		DisplayServer.VSYNC_ADAPTIVE: return "adaptive"
		DisplayServer.VSYNC_MAILBOX: return "mailbox"
	return "unknown(%d)" % mode

static func _v(code: int, error: String) -> Dictionary:
	return {"code": code, "error": error}
