extends RefCounted
## Spec §8.2 (scene state, any machine): poses sampled at fixed timestamps are
## identical across two instances, and depend on time only — not on history.

const Timeline := preload("res://harness/timeline.gd")
const SCENE := "res://scenes/flythrough/flythrough.tscn"
const MIN_ASSERTIONS := 10
const TIMES := [0.0, 1234.5, 4000.0, 7999.0, 8000.0, 9000.0]

func run(t) -> void:
	var root: Window = (Engine.get_main_loop() as SceneTree).root
	var a: Node = load(SCENE).instantiate()
	var b: Node = load(SCENE).instantiate()
	root.add_child(a)
	root.add_child(b)

	t.begin("scene API")
	t.eq(Timeline.validate(a.get_zones(), a.get_lap_ms()), "", "zones valid for the lap")
	t.ok(a.state_snapshot().size() > 1, "snapshot covers the camera and moving content")

	t.begin("scene state determinism")
	for ts in TIMES:
		a.set_time(ts)
		b.set_time(ts)
		t.ok(a.state_snapshot() == b.state_snapshot(), "identical state at %s ms" % ts)
	a.set_time(7000.0)
	a.set_time(1234.5)
	b.set_time(1234.5)
	t.ok(a.state_snapshot() == b.state_snapshot(), "pose depends on time only, not on history")
	a.set_time(0.0)
	var cam0: Transform3D = a.state_snapshot()["Camera"]
	a.set_time(4000.0)
	t.ok(a.state_snapshot()["Camera"] != cam0, "camera moves over the lap")

	a.free()
	b.free()
