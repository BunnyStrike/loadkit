extends RefCounted
## Spec §8.2 (scene state, any machine): the flythrough's observable state at
## fixed timestamps is identical across two instances, and it depends on time
## only, not on history.

const Timeline := preload("res://harness/timeline.gd")
const SCENE := "res://scenes/flythrough/flythrough.tscn"
const MIN_ASSERTIONS := 17
const TIMES := [0.0, 750.0, 5000.0, 13249.0, 13251.0, 20000.0, 40000.0, 60000.0, 70000.0, 76500.0, 90000.0]

func run(t) -> void:
	var root: Window = (Engine.get_main_loop() as SceneTree).root
	var a: Node = load(SCENE).instantiate()
	var b: Node = load(SCENE).instantiate()
	root.add_child(a)
	root.add_child(b)

	t.begin("scene API")
	t.eq(Timeline.validate(a.get_zones(), a.get_lap_ms()), "", "zones valid for the lap")
	t.eq(a.get_zones().size(), 6, "six zones")

	t.begin("scene state determinism")
	for ts in TIMES:
		a.set_time(ts)
		b.set_time(ts)
		t.ok(a.state_snapshot() == b.state_snapshot(), "identical state at %s ms" % ts)
	a.set_time(60000.0)
	a.set_time(5000.0)
	b.set_time(5000.0)
	t.ok(a.state_snapshot() == b.state_snapshot(), "pose depends on time only, not on history")

	t.begin("zone switching")
	a.set_time(5000.0)
	var env_geometry: Environment = a.get_node("Camera").environment
	a.set_time(20000.0)
	t.eq(a.state_snapshot()["active"], 1, "lights zone active at 20 s")
	t.ok(a.get_node("Camera").environment != env_geometry, "camera switched to the lights zone's environment")
	var visible := 0
	for c in a.get_children():
		if c is Node3D and not (c is Camera3D) and c.visible:
			visible += 1
	t.eq(visible, 1, "only the active zone is visible")

	a.free()
	b.free()
