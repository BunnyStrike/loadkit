extends Node3D
## Base for the six flythrough zones (spec §5.2). There is no class_name: zones
## extend it by path.
##
## Life cycle, driven by flythrough.gd:
##   build(rng_seed)  once, in _ready: builds ALL content from a fixed seed (spec §5.3).
##   activated()      each time the zone becomes the visible one (mid-transition).
##   set_time(t_ms)   every frame while active: animation as a pure function of the
##                    LAP time t_ms, never of frame count or delta. A zone may also
##                    advance frame-driven internal state of its own (particles),
##                    but everything reported by snapshot() stays a pure function
##                    of t_ms.
## The zone also tells the flythrough how to render it: camera_path(),
## environment(), camera_attributes().
## Content counts are constants in each zone. They are the S3 tuning knobs and
## must never vary per preset: presets change render quality only (spec §5.4).

var _env: Environment
var _movers: Array[Node3D] = []

func build(_rng_seed: int) -> void:
	_env = base_environment()

func activated() -> void:
	pass

func set_time(_t_ms: float) -> void:
	pass

## An orbit around the zone centre, swept linearly from angle_from to angle_to
## (radians) across the zone's time window. The camera looks at centre + look.
func camera_path() -> Dictionary:
	return {"radius": 40.0, "height": 12.0, "angle_from": 0.0, "angle_to": PI / 2.0, "look": Vector3(0.0, 2.0, 0.0)}

func environment() -> Environment:
	return _env

func camera_attributes() -> CameraAttributes:
	return null

## Counts of what build() actually created, read back from the node tree. Each
## zone's test checks them against that zone's specified content.
func stats() -> Dictionary:
	return {}

## node name -> transform for everything the zone moves (determinism tests).
## Only the active zone's snapshot is used, so cross-zone collisions are safe.
func snapshot() -> Dictionary:
	var out := {}
	for m in _movers:
		out[String(m.name)] = m.transform
	return out

## The shared baseline: procedural sky, filmic tonemap and sky ambient light.
## Each zone switches its own effects on top of it.
static func base_environment() -> Environment:
	var env := Environment.new()
	env.background_mode = Environment.BG_SKY
	var sky := Sky.new()
	sky.sky_material = ProceduralSkyMaterial.new()
	env.sky = sky
	env.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	return env

static func material(color: Color, roughness := 0.8, metallic := 0.0) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = color
	m.roughness = roughness
	m.metallic = metallic
	return m

static func emissive(color: Color, energy: float) -> StandardMaterial3D:
	var m := material(color, 0.5)
	m.emission_enabled = true
	m.emission = color
	m.emission_energy_multiplier = energy
	return m

## Converts a PrimitiveMesh to an ArrayMesh with generated LODs, so the preset's
## mesh_lod_threshold has something to act on.
static func lod_mesh(src: PrimitiveMesh) -> ArrayMesh:
	var st := SurfaceTool.new()
	st.create_from(src, 0)
	var im := ImporterMesh.new()
	im.add_surface(Mesh.PRIMITIVE_TRIANGLES, st.commit_to_arrays())
	im.generate_lods(25.0, 60.0, [])
	return im.get_mesh()

func add_sun(rotation_deg: Vector3, energy := 1.0) -> DirectionalLight3D:
	var sun := DirectionalLight3D.new()
	sun.name = "Sun"
	sun.shadow_enabled = true
	sun.rotation_degrees = rotation_deg
	sun.light_energy = energy
	add_child(sun)
	return sun

func add_floor(size: Vector2, mat: StandardMaterial3D) -> MeshInstance3D:
	var mesh := PlaneMesh.new()
	mesh.size = size
	var f := MeshInstance3D.new()
	f.name = "Floor"
	f.mesh = mesh
	f.material_override = mat
	add_child(f)
	return f
