extends SceneTree
## Renders one frame per zone at a fixed simulated frame rate and saves it as a
## PNG. Used by tests/pixel_determinism.sh for spec §8.2's same-machine pixel check.
## Run it windowed, NOT headless:
##   godot --path superbench --fixed-fps 60 --windowed --resolution 1280x720 \
##     --script res://tools/zone_frames.gd -- --out=<dir> --preset=<name> [--after-lap]
## With --after-lap, it first steps one whole lap (t = 0 .. lap_ms in fixed
## LAP_STEP_MS increments, one frame each), exactly like the harness warm-up. That
## activates every zone once, so the captures below exercise the harness's second
## activation of each zone instead of a cold one.
## Then, for each zone:
## 1. Start at the zone's start + ZONE_OFFSET_MS.
## 2. Render SETTLE_FRAMES frames, advancing scene time by 1000/FPS each frame.
##    These are the same deltas that --fixed-fps gives the engine, so particles and
##    temporal effects see an identical history on every run.
## 3. Capture the last frame.

const Presets := preload("res://harness/presets.gd")
const SCENE := "res://scenes/flythrough/flythrough.tscn"
const FPS := 60.0
const SETTLE_FRAMES := 30
const ZONE_OFFSET_MS := 2000.0
## The harness warm-up step (harness/bench.gd WARMUP_STEP_MS).
const LAP_STEP_MS := 1000.0 / 30.0

func _initialize() -> void:
	# Nodes added during _initialize() get no _ready() until the loop starts.
	await process_frame
	var out := ""
	var preset_name := "high"
	var after_lap := false
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--out="):
			out = a.substr(6)
		elif a.begins_with("--preset="):
			preset_name = a.substr(9)
		elif a == "--after-lap":
			after_lap = true
	if out == "":
		printerr("zone_frames: --out=<dir> is required")
		quit(2)
		return
	var preset: Dictionary = Presets.load_preset(preset_name)
	if preset.is_empty():
		printerr("zone_frames: unknown preset %s" % preset_name)
		quit(2)
		return
	DirAccess.make_dir_recursive_absolute(out)
	Presets.apply(preset, root)
	var scene: Node = load(SCENE).instantiate()
	root.add_child(scene)
	if after_lap:
		var lap_t := 0.0
		while lap_t <= scene.get_lap_ms():
			scene.set_time(lap_t)
			await RenderingServer.frame_post_draw
			lap_t += LAP_STEP_MS
		print("zone_frames: stepped one lap to %.0f ms" % (lap_t - LAP_STEP_MS))
	for z in scene.get_zones():
		var start := float(z["t_start_ms"]) + ZONE_OFFSET_MS
		for f in SETTLE_FRAMES + 1:
			scene.set_time(start + float(f) * 1000.0 / FPS)
			await RenderingServer.frame_post_draw
		var path := out.path_join("%s.png" % z["id"])
		if root.get_texture().get_image().save_png(path) != OK:
			printerr("zone_frames: cannot write %s" % path)
			quit(1)
			return
		print("zone_frames: wrote %s" % path)
	quit(0)
