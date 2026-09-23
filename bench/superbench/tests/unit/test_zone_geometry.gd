extends RefCounted

const Zone := preload("res://scenes/flythrough/zones/zone_geometry.gd")
const MIN_ASSERTIONS := 9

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

	# One field-wide MultiMesh contains the orbiting camera, so it can never be
	# frustum-culled and its LOD never engages. Square tiles can be.
	t.begin("zone geometry: the field is tiled so LOD and culling engage")
	var tiles: Array = []
	for c in z.get_children():
		if c is MultiMeshInstance3D:
			tiles.append(c)
	var per_side := Zone.FIELD_X / Zone.FIELD_TILE
	t.eq(tiles.size(), per_side * (Zone.FIELD_Z / Zone.FIELD_TILE), "one MultiMeshInstance3D per tile")
	var names := {}
	var shared := true
	for tile in tiles:
		names[String(tile.name)] = true
		shared = shared and tile.multimesh.mesh == tiles[0].multimesh.mesh
	t.eq(names.size(), tiles.size(), "tile names are unique")
	t.ok(shared, "every tile shares the one LOD mesh")
	# Same seed, same draw order as the untiled field: instance (x, z) keeps its
	# transform, whichever tile now holds it. Read back through MultiMesh.buffer
	# (get_instance_transform returns identity under the headless renderer).
	var rng := RandomNumberGenerator.new()
	rng.seed = 7
	var placed := true
	for x in Zone.FIELD_X:
		for zz in Zone.FIELD_Z:
			var s := rng.randf_range(0.4, 0.95)
			var want := Transform3D(Basis().scaled(Vector3.ONE * s), Vector3((x - Zone.FIELD_X / 2.0) * Zone.FIELD_SPACING, s, (zz - Zone.FIELD_Z / 2.0) * Zone.FIELD_SPACING))
			var tile: MultiMeshInstance3D = z.get_node("Field_%02d_%02d" % [x / Zone.FIELD_TILE, zz / Zone.FIELD_TILE])
			var b: PackedFloat32Array = tile.multimesh.buffer
			var o := ((x % Zone.FIELD_TILE) * Zone.FIELD_TILE + zz % Zone.FIELD_TILE) * 12
			var got := Transform3D(Vector3(b[o], b[o + 4], b[o + 8]), Vector3(b[o + 1], b[o + 5], b[o + 9]), Vector3(b[o + 2], b[o + 6], b[o + 10]), Vector3(b[o + 3], b[o + 7], b[o + 11]))
			placed = placed and tile.transform == Transform3D.IDENTITY and got.is_equal_approx(want)
	t.ok(placed, "placement and seed order match the untiled field")
	z.free()
