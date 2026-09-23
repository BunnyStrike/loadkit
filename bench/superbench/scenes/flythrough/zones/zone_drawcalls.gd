extends "res://scenes/flythrough/zones/zone_base.gd"
## Zone 6 — drawcalls (spec §5.2): CPU submission.
## Content:
## - Thousands of objects. Each has its OWN mesh and its OWN material, so the
##   renderer cannot instance or batch any of them.
## - A ring of procedurally skinned "worm" characters. Each worm's bones bend as a
##   function of time.
## The content counts below are tuning knobs (S3 Task 10). Never vary them per preset.

const OBJECTS := 3000
const GRID_X := 60
const SPACING := 2.4
const WORMS := 24
const WORM_BONES := 8
const WORM_LENGTH := 6.0
const WORM_RADIUS := 0.35
const WORM_SIDES := 12
const WORM_RING := 20.0

var _skeletons: Array[Skeleton3D] = []

func camera_path() -> Dictionary:
	return {"radius": 52.0, "height": 16.0, "angle_from": 0.4, "angle_to": 2.6, "look": Vector3(0.0, 1.0, 0.0)}

func build(rng_seed: int) -> void:
	super(rng_seed)
	var rng := RandomNumberGenerator.new()
	rng.seed = rng_seed
	add_sun(Vector3(-45.0, 20.0, 0.0))
	add_floor(Vector2(200.0, 200.0), material(Color(0.36, 0.36, 0.34)))
	var rows := ceili(float(OBJECTS) / float(GRID_X))
	for i in OBJECTS:
		var mesh: PrimitiveMesh
		match i % 3:
			0:
				var box := BoxMesh.new()
				box.size = Vector3(rng.randf_range(0.5, 1.8), rng.randf_range(0.5, 2.5), rng.randf_range(0.5, 1.8))
				mesh = box
			1:
				var cyl := CylinderMesh.new()
				cyl.top_radius = rng.randf_range(0.2, 0.8)
				cyl.bottom_radius = rng.randf_range(0.3, 0.9)
				cyl.height = rng.randf_range(0.6, 2.5)
				mesh = cyl
			_:
				var prism := PrismMesh.new()
				prism.size = Vector3(rng.randf_range(0.6, 1.8), rng.randf_range(0.6, 2.2), rng.randf_range(0.6, 1.8))
				mesh = prism
		var mi := MeshInstance3D.new()
		mi.name = "Obj_%04d" % i
		mi.mesh = mesh
		mi.material_override = material(Color.from_hsv(rng.randf(), rng.randf_range(0.3, 0.8), rng.randf_range(0.5, 1.0)))
		var gx := i % GRID_X
		var gz := floori(float(i) / float(GRID_X))
		mi.position = Vector3((gx - (GRID_X - 1) / 2.0) * SPACING, mesh.get_aabb().size.y / 2.0, (gz - (rows - 1) / 2.0) * SPACING)
		add_child(mi)
	var worm_mesh := _worm_mesh()
	var worm_mat := material(Color(0.85, 0.45, 0.4), 0.6)
	worm_mat.cull_mode = BaseMaterial3D.CULL_DISABLED
	var seg := WORM_LENGTH / float(WORM_BONES)
	for w in WORMS:
		var sk := Skeleton3D.new()
		sk.name = "Worm_%02d" % w
		for b in WORM_BONES:
			sk.add_bone("b%d" % b)
			if b > 0:
				sk.set_bone_parent(b, b - 1)
			var rest := Transform3D(Basis(), Vector3(0.0, 0.0 if b == 0 else seg, 0.0))
			sk.set_bone_rest(b, rest)
			sk.set_bone_pose_position(b, rest.origin)
		var a := TAU * float(w) / float(WORMS)
		sk.position = Vector3(cos(a) * WORM_RING, 0.0, sin(a) * WORM_RING)
		add_child(sk)
		var mi := MeshInstance3D.new()
		mi.name = "Body"
		mi.mesh = worm_mesh
		mi.material_override = worm_mat
		sk.add_child(mi)
		mi.skeleton = NodePath("..")
		mi.skin = sk.create_skin_from_rest_transforms()
		_skeletons.append(sk)
	set_time(0.0)

func set_time(t_ms: float) -> void:
	var s := t_ms / 1000.0
	for w in _skeletons.size():
		var sk := _skeletons[w]
		for b in WORM_BONES:
			sk.set_bone_pose_rotation(b, Quaternion(Vector3(0.0, 0.0, 1.0), 0.35 * sin(s * 2.0 + float(w) * 0.9 + float(b) * 0.7)))

func snapshot() -> Dictionary:
	var out := super()
	for sk in _skeletons:
		for b in WORM_BONES:
			out["%s/b%d" % [sk.name, b]] = sk.get_bone_pose_rotation(b)
	return out

func stats() -> Dictionary:
	var objects := 0
	var meshes := {}
	var materials := {}
	for c in get_children():
		if c is MeshInstance3D and String(c.name).begins_with("Obj_"):
			objects += 1
			meshes[c.mesh.get_instance_id()] = true
			materials[c.material_override.get_instance_id()] = true
	return {"objects": objects, "unique_meshes": meshes.size(), "unique_materials": materials.size(), "skinned": _skeletons.size()}

## A tube along +Y. Each vertex is weighted fully to one bone: bone b covers
## four rings of the tube.
func _worm_mesh() -> ArrayMesh:
	var rows := WORM_BONES * 4 + 1
	var verts := PackedVector3Array()
	var normals := PackedVector3Array()
	var bones := PackedInt32Array()
	var weights := PackedFloat32Array()
	var indices := PackedInt32Array()
	for r in rows:
		var y := WORM_LENGTH * float(r) / float(rows - 1)
		var b := mini(floori(float(r) / 4.0), WORM_BONES - 1)
		for s in WORM_SIDES:
			var a := TAU * float(s) / float(WORM_SIDES)
			var n := Vector3(cos(a), 0.0, sin(a))
			verts.append(n * WORM_RADIUS + Vector3(0.0, y, 0.0))
			normals.append(n)
			bones.append_array([b, 0, 0, 0])
			weights.append_array([1.0, 0.0, 0.0, 0.0])
	for r in rows - 1:
		for s in WORM_SIDES:
			var a0 := r * WORM_SIDES + s
			var a1 := r * WORM_SIDES + (s + 1) % WORM_SIDES
			indices.append_array([a0, a0 + WORM_SIDES, a1, a1, a0 + WORM_SIDES, a1 + WORM_SIDES])
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = verts
	arrays[Mesh.ARRAY_NORMAL] = normals
	arrays[Mesh.ARRAY_BONES] = bones
	arrays[Mesh.ARRAY_WEIGHTS] = weights
	arrays[Mesh.ARRAY_INDEX] = indices
	var m := ArrayMesh.new()
	m.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	return m
