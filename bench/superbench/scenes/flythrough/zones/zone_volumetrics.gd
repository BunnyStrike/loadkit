extends "res://scenes/flythrough/zones/zone_base.gd"
## Zone 4 — volumetrics (spec §5.2): post-processing + volumetrics.
## Content:
## - volumetric fog, with drifting fog volumes lit by coloured omni lights;
## - a colonnade for SSAO and glow;
## - near and far depth of field.
## The preset's volumetric fog size/depth and SSAO quality scale the cost.
## The content counts below are tuning knobs (S3 Task 10); never vary them per preset.

const FOG_VOLUMES := 8
const COLUMNS := 48
const FOG_LIGHTS := 10

var _attrs: CameraAttributesPractical
var _params: Array = []

func camera_path() -> Dictionary:
	return {"radius": 30.0, "height": 7.0, "angle_from": 0.3, "angle_to": 2.3, "look": Vector3(0.0, 4.0, 0.0)}

func camera_attributes() -> CameraAttributes:
	return _attrs

func build(rng_seed: int) -> void:
	super(rng_seed)
	var rng := RandomNumberGenerator.new()
	rng.seed = rng_seed
	_env.volumetric_fog_enabled = true
	_env.volumetric_fog_density = 0.02
	_env.ssao_enabled = true
	_env.glow_enabled = true
	_attrs = CameraAttributesPractical.new()
	_attrs.dof_blur_far_enabled = true
	_attrs.dof_blur_far_distance = 45.0
	_attrs.dof_blur_near_enabled = true
	_attrs.dof_blur_near_distance = 3.0
	_attrs.dof_blur_amount = 0.1
	add_sun(Vector3(-20.0, 40.0, 0.0), 0.8)
	add_floor(Vector2(140.0, 140.0), material(Color(0.4, 0.38, 0.36)))
	var column := BoxMesh.new()
	column.size = Vector3(1.5, 12.0, 1.5)
	var column_mat := material(Color(0.75, 0.72, 0.66))
	for i in COLUMNS:
		var ring := 14.0 if i % 2 == 0 else 24.0
		var a := TAU * float(i) / float(COLUMNS)
		var mi := MeshInstance3D.new()
		mi.name = "Column_%02d" % i
		mi.mesh = column
		mi.material_override = column_mat
		mi.position = Vector3(cos(a) * ring, 6.0, sin(a) * ring)
		add_child(mi)
	for i in FOG_VOLUMES:
		var fog := FogVolume.new()
		fog.name = "Fog_%d" % i
		fog.size = Vector3(14.0, 6.0, 14.0)
		var fm := FogMaterial.new()
		fm.density = 0.5
		fm.albedo = Color.from_hsv(rng.randf(), 0.25, 1.0)
		fog.material = fm
		add_child(fog)
		_movers.append(fog)
		_params.append({"radius": rng.randf_range(8.0, 22.0), "angle": rng.randf() * TAU})
	for i in FOG_LIGHTS:
		var light := OmniLight3D.new()
		light.name = "FogLight_%d" % i
		light.omni_range = 12.0
		light.light_energy = 2.0
		light.light_color = Color.from_hsv(rng.randf(), 0.7, 1.0)
		var a := TAU * float(i) / float(FOG_LIGHTS)
		light.position = Vector3(cos(a) * 19.0, 2.5, sin(a) * 19.0)
		add_child(light)
	set_time(0.0)

func set_time(t_ms: float) -> void:
	var s := t_ms / 1000.0
	for i in _movers.size():
		var p: Dictionary = _params[i]
		var a: float = float(p["angle"]) + s * 0.08
		_movers[i].position = Vector3(cos(a) * float(p["radius"]), 3.0, sin(a) * float(p["radius"]))

func stats() -> Dictionary:
	var volumes := 0
	for c in get_children():
		if c is FogVolume:
			volumes += 1
	return {
		"fog": _env.volumetric_fog_enabled,
		"fog_volumes": volumes,
		"ssao": _env.ssao_enabled,
		"glow": _env.glow_enabled,
		"dof": _attrs.dof_blur_far_enabled and _attrs.dof_blur_near_enabled,
	}
