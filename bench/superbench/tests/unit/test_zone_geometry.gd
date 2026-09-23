extends RefCounted

const Zone := preload("res://scenes/flythrough/zones/zone_geometry.gd")
const MIN_ASSERTIONS := 5

func run(t) -> void:
	var root: Window = (Engine.get_main_loop() as SceneTree).root
	var z: Node3D = Zone.new()
	root.add_child(z)
	z.build(7)
	var st: Dictionary = z.stats()
	t.begin("zone geometry: content (spec §5.2 — dense instanced + unique meshes, LOD)")
	t.eq(st["field_instances"], Zone.FIELD_X * Zone.FIELD_Z, "MultiMesh field fully populated")
	t.ok(st["field_instances"] >= 10000, "the field is dense (>= 10k instances)")
	t.eq(st["unique_meshes"], Zone.UNIQUE, "every unique high-poly mesh built")
	t.ok(st["field_mesh_has_surfaces"], "field mesh built through lod_mesh()")
	t.ok(not z.environment().sdfgi_enabled and not z.environment().volumetric_fog_enabled, "no other zone's effects leak in")
	z.free()
