extends RefCounted

const Zone := preload("res://scenes/flythrough/zones/zone_volumetrics.gd")
const MIN_ASSERTIONS := 6

func run(t) -> void:
	var root: Window = (Engine.get_main_loop() as SceneTree).root
	var z: Node3D = Zone.new()
	root.add_child(z)
	z.build(7)
	var st: Dictionary = z.stats()
	t.begin("zone volumetrics: content (spec §5.2 — volumetric fog, SSAO, glow, DOF)")
	t.ok(st["fog"], "volumetric fog enabled")
	t.eq(st["fog_volumes"], Zone.FOG_VOLUMES, "every fog volume built")
	t.ok(st["ssao"], "SSAO enabled")
	t.ok(st["glow"], "glow enabled")
	t.ok(st["dof"], "near + far DOF enabled")
	t.ok(z.camera_attributes() is CameraAttributesPractical, "the zone supplies camera attributes")
	z.free()
