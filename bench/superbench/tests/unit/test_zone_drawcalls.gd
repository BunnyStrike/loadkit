extends RefCounted

const Zone := preload("res://scenes/flythrough/zones/zone_drawcalls.gd")
const MIN_ASSERTIONS := 6

func run(t) -> void:
	var root: Window = (Engine.get_main_loop() as SceneTree).root
	var z: Node3D = Zone.new()
	root.add_child(z)
	z.build(7)
	var st: Dictionary = z.stats()
	t.begin("zone drawcalls: content (spec §5.2 — thousands of unique non-instanced objects + skinned characters)")
	t.eq(st["objects"], Zone.OBJECTS, "every object built")
	t.ok(st["objects"] >= 2000, "thousands of objects")
	t.eq(st["unique_meshes"], Zone.OBJECTS, "no two objects share a mesh (nothing instanced)")
	t.eq(st["unique_materials"], Zone.OBJECTS, "no two objects share a material (nothing batched)")
	t.eq(st["skinned"], Zone.WORMS, "every skinned character built")
	z.set_time(0.0)
	var before: Dictionary = z.snapshot()
	z.set_time(3000.0)
	t.ok(z.snapshot() != before, "skinned characters animate with time")
	z.free()
