extends "res://scenes/flythrough/zones/zone_base.gd"
## Zone 1 — geometry (spec §5.2): vertex/raster throughput.
## Content: a dense MultiMesh field of LOD-generated spheres, plus unique
## high-poly meshes that rotate. The preset's mesh_lod_threshold scales the cost.
## The content counts below are tuning knobs (S3 Task 10); never vary them per preset.

const FIELD_X := 110
const FIELD_Z := 110
const FIELD_SPACING := 2.2
const SPHERE_RADIAL := 32
const SPHERE_RINGS := 16
const UNIQUE := 160
const UNIQUE_RADIAL := 96
const UNIQUE_RINGS := 48

var _field: MultiMeshInstance3D

func camera_path() -> Dictionary:
	return {"radius": 75.0, "height": 24.0, "angle_from": 0.2, "angle_to": 2.4, "look": Vector3(0.0, 2.0, 0.0)}

func build(rng_seed: int) -> void:
	super(rng_seed)
	var rng := RandomNumberGenerator.new()
	rng.seed = rng_seed
	add_sun(Vector3(-50.0, 35.0, 0.0))
	add_floor(Vector2(320.0, 320.0), material(Color(0.33, 0.35, 0.38)))
	var sphere := SphereMesh.new()
	sphere.radial_segments = SPHERE_RADIAL
	sphere.rings = SPHERE_RINGS
	var mm := MultiMesh.new()
	mm.transform_format = MultiMesh.TRANSFORM_3D
	mm.mesh = lod_mesh(sphere)
	mm.instance_count = FIELD_X * FIELD_Z
	for x in FIELD_X:
		for z in FIELD_Z:
			var s := rng.randf_range(0.4, 0.95)
			var pos := Vector3((x - FIELD_X / 2.0) * FIELD_SPACING, s, (z - FIELD_Z / 2.0) * FIELD_SPACING)
			mm.set_instance_transform(x * FIELD_Z + z, Transform3D(Basis().scaled(Vector3.ONE * s), pos))
	_field = MultiMeshInstance3D.new()
	_field.name = "Field"
	_field.multimesh = mm
	_field.material_override = material(Color(0.62, 0.64, 0.7), 0.5)
	add_child(_field)
	for i in UNIQUE:
		var m := SphereMesh.new()
		m.radial_segments = UNIQUE_RADIAL
		m.rings = UNIQUE_RINGS
		m.radius = rng.randf_range(1.0, 2.5)
		m.height = m.radius * rng.randf_range(1.2, 3.0)
		var mi := MeshInstance3D.new()
		mi.name = "Unique_%03d" % i
		mi.mesh = lod_mesh(m)
		mi.material_override = material(Color.from_hsv(rng.randf(), 0.5, 0.85), 0.35)
		var a := TAU * float(i) / float(UNIQUE)
		var r := rng.randf_range(30.0, 55.0)
		mi.position = Vector3(cos(a) * r, 4.0, sin(a) * r)
		add_child(mi)
		_movers.append(mi)
	set_time(0.0)

func set_time(t_ms: float) -> void:
	var s := t_ms / 1000.0
	for i in _movers.size():
		_movers[i].rotation = Vector3(s * 0.2, s * (0.3 + 0.05 * float(i % 9)), 0.0)

func stats() -> Dictionary:
	var unique := 0
	for c in get_children():
		if c is MeshInstance3D and String(c.name).begins_with("Unique_"):
			unique += 1
	return {
		"field_instances": _field.multimesh.instance_count,
		"unique_meshes": unique,
		"field_mesh_has_surfaces": _field.multimesh.mesh.get_surface_count() > 0,
	}
