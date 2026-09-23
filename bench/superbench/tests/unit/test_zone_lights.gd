extends RefCounted

const Zone := preload("res://scenes/flythrough/zones/zone_lights.gd")
const MIN_ASSERTIONS := 7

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

	# activated() re-allocates the positional shadow atlas (see zone_lights.gd).
	# It must do so at the preset's own size and depth format, and leave the
	# viewport's settings as the preset set them (the harness reads them back).
	t.begin("zone lights: activation keeps the preset's shadow atlas settings")
	var vp := z.get_viewport()
	var size := vp.positional_shadow_atlas_size
	var bits16 := vp.positional_shadow_atlas_16_bits
	z.activated()
	t.eq(vp.positional_shadow_atlas_size, size, "atlas size unchanged after activation")
	t.eq(vp.positional_shadow_atlas_16_bits, bits16, "atlas depth format unchanged after activation")
	z.free()
