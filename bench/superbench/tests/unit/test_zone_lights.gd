extends RefCounted

const Zone := preload("res://scenes/flythrough/zones/zone_lights.gd")
const MIN_ASSERTIONS := 5

func run(t) -> void:
	var root: Window = (Engine.get_main_loop() as SceneTree).root
	var z: Node3D = Zone.new()
	root.add_child(z)
	z.build(7)
	var st: Dictionary = z.stats()
	t.begin("zone lights: content (spec §5.2 — dozens of dynamic omni/spot lights, all casting shadows)")
	t.eq(st["omni"], Zone.OMNI, "every omni light built")
	t.eq(st["spot"], Zone.SPOT, "every spot light built")
	t.ok(st["omni"] + st["spot"] >= 24, "dozens of lights")
	t.eq(st["shadowed"], Zone.OMNI + Zone.SPOT, "all of them cast shadows")
	z.set_time(0.0)
	var p0: Vector3 = z.get_node("Omni_00").position
	z.set_time(5000.0)
	t.ok(z.get_node("Omni_00").position != p0, "lights move with time")
	z.free()
