extends Node3D
## S1 placeholder flythrough: ONE zone of procedural content on a time-driven
## camera. S3 replaces the content with the six real zones behind the same API.
##
## Scene API (CONTRACT.md "Scene API"): get_zones(), get_lap_ms(), set_time(t_ms).
## Determinism (spec §5.3): every pose is a pure function of t_ms; placement uses
## a fixed seed; everything is built in _ready() — nothing streams in later.

const LAP_MS := 8000.0
const ZONES := [
	{"id": "geometry", "name": "Geometry", "t_start_ms": 1000.0, "t_end_ms": 7000.0},
]
const SEED := 20260922
const GRID := 16
const SPACING := 3.0
const ORBIT_RADIUS := 34.0
const ORBIT_HEIGHT := 9.0
const LOOK_AT := Vector3(0.0, 2.0, 0.0)

var _camera: Camera3D
var _movers: Array[Node3D] = []

func _ready() -> void:
	_camera = Camera3D.new()
	_camera.name = "Camera"
	_camera.current = true
	add_child(_camera)
	_build_environment()
	_build_pillars()
	set_time(0.0)

func get_zones() -> Array:
	return ZONES.duplicate(true)

func get_lap_ms() -> float:
	return LAP_MS

func set_time(t_ms: float) -> void:
	var u := clampf(t_ms, 0.0, LAP_MS) / LAP_MS
	var angle := TAU * u
	var pos := Vector3(cos(angle) * ORBIT_RADIUS, ORBIT_HEIGHT, sin(angle) * ORBIT_RADIUS)
	_camera.transform = Transform3D(Basis(), pos).looking_at(LOOK_AT, Vector3.UP)
	var seconds := clampf(t_ms, 0.0, LAP_MS) / 1000.0
	for i in _movers.size():
		_movers[i].rotation = Vector3(0.0, seconds * (0.5 + 0.1 * float(i % 7)), 0.0)

## Node name -> transform of everything that moves. Used by determinism tests.
func state_snapshot() -> Dictionary:
	var out := {"Camera": _camera.transform}
	for m in _movers:
		out[m.name] = m.transform
	return out

func _build_environment() -> void:
	var env := Environment.new()
	env.background_mode = Environment.BG_SKY
	var sky := Sky.new()
	sky.sky_material = ProceduralSkyMaterial.new()
	env.sky = sky
	env.ssao_enabled = true
	env.glow_enabled = true
	var world := WorldEnvironment.new()
	world.name = "World"
	world.environment = env
	add_child(world)
	var sun := DirectionalLight3D.new()
	sun.name = "Sun"
	sun.shadow_enabled = true
	sun.rotation_degrees = Vector3(-50.0, 30.0, 0.0)
	add_child(sun)
	var floor_mesh := PlaneMesh.new()
	floor_mesh.size = Vector2(120.0, 120.0)
	var floor_node := MeshInstance3D.new()
	floor_node.name = "Floor"
	floor_node.mesh = floor_mesh
	add_child(floor_node)

func _build_pillars() -> void:
	var rng := RandomNumberGenerator.new()
	rng.seed = SEED
	var mesh := BoxMesh.new()
	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(0.70, 0.72, 0.75)
	mat.roughness = 0.4
	for x in GRID:
		for z in GRID:
			var h := rng.randf_range(1.0, 8.0)
			var p := MeshInstance3D.new()
			p.name = "Pillar_%02d_%02d" % [x, z]
			p.mesh = mesh
			p.material_override = mat
			p.scale = Vector3(1.2, h, 1.2)
			p.position = Vector3((x - GRID / 2.0) * SPACING, h / 2.0, (z - GRID / 2.0) * SPACING)
			add_child(p)
			_movers.append(p)
