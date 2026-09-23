extends RefCounted
## Every zone honours the zone contract: it builds from a seed, provides an
## environment and a sane camera path, its content actually moves, and its
## animation is a pure function of lap time (same time → same state, regardless
## of history).

const Layout := preload("res://scenes/flythrough/layout.gd")
const MIN_ASSERTIONS := 48

func run(t) -> void:
	var root: Window = (Engine.get_main_loop() as SceneTree).root
	var zones: Array = Layout.zones()
	for i in Layout.ZONE_SCRIPTS.size():
		var script: Script = load(Layout.ZONE_SCRIPTS[i])
		t.begin("zone contract: %s" % Layout.ORDER[i][0])
		var a: Node3D = script.new()
		var b: Node3D = script.new()
		root.add_child(a)
		root.add_child(b)
		a.build(100 + i)
		b.build(100 + i)
		t.ok(a.environment() is Environment, "provides an Environment")
		var p: Dictionary = a.camera_path()
		t.ok(p.has_all(["radius", "height", "angle_from", "angle_to", "look"]), "camera path complete")
		t.ok(float(p["radius"]) + float(p["height"]) < Layout.CAMERA_FAR * 0.5, "camera stays well inside the far plane")
		var s: float = zones[i]["t_start_ms"]
		var e: float = zones[i]["t_end_ms"]
		for ts in [s, (s + e) / 2.0, e - 1.0]:
			a.set_time(ts)
			b.set_time(ts)
			t.ok(a.snapshot() == b.snapshot(), "same seed + same time → same state at %s ms" % ts)
		a.set_time(s)
		var at_start: Dictionary = a.snapshot()
		a.set_time((s + e) / 2.0)
		t.ok(not at_start.is_empty() and at_start != a.snapshot(), "content moves: start and midpoint states differ")
		a.set_time(e - 1.0)
		a.set_time(s)
		b.set_time(s)
		t.ok(a.snapshot() == b.snapshot(), "state depends on time only, not on history")
		a.free()
		b.free()
