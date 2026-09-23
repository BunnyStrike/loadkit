extends "res://scenes/flythrough/zones/zone_base.gd"
## Zone 2 — lights (spec §5.2): lighting + shadow maps. Dozens of moving omni and
## spot lights, every one casting shadows, over a field of pillars. The preset's
## shadow atlas size and soft-shadow quality scale the cost.
## The content counts below are tuning knobs (S3 Task 10); never vary them per preset.

const OMNI := 32
const SPOT := 16
const PILLARS_X := 10
const PILLARS_Z := 8
const PILLAR_SPACING := 6.0

var _params: Array = []

func camera_path() -> Dictionary:
	return {"radius": 38.0, "height": 12.0, "angle_from": 0.5, "angle_to": 2.9, "look": Vector3(0.0, 2.0, 0.0)}

func build(rng_seed: int) -> void:
	super(rng_seed)
	var rng := RandomNumberGenerator.new()
	rng.seed = rng_seed
	# Night. There is no sun, the background is dark and the ambient light is dim,
	# so this zone's cost is its own lights.
	_env.background_mode = Environment.BG_COLOR
	_env.background_color = Color(0.01, 0.01, 0.015)
	_env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	_env.ambient_light_color = Color(0.04, 0.04, 0.05)
	add_floor(Vector2(160.0, 160.0), material(Color(0.5, 0.5, 0.52)))
	var box := BoxMesh.new()
	box.size = Vector3(1.2, 6.0, 1.2)
	var pillar_mat := material(Color(0.7, 0.68, 0.64))
	for x in PILLARS_X:
		for z in PILLARS_Z:
			var p := MeshInstance3D.new()
			p.name = "Pillar_%02d_%02d" % [x, z]
			p.mesh = box
			p.material_override = pillar_mat
			p.position = Vector3((x - (PILLARS_X - 1) / 2.0) * PILLAR_SPACING, 3.0, (z - (PILLARS_Z - 1) / 2.0) * PILLAR_SPACING)
			add_child(p)
	for i in OMNI + SPOT:
		var light: Light3D
		if i < OMNI:
			var omni := OmniLight3D.new()
			omni.name = "Omni_%02d" % i
			omni.omni_range = 14.0
			light = omni
		else:
			var spot := SpotLight3D.new()
			spot.name = "Spot_%02d" % (i - OMNI)
			spot.spot_range = 24.0
			spot.spot_angle = 32.0
			spot.rotation_degrees = Vector3(-90.0, 0.0, 0.0)
			light = spot
		light.shadow_enabled = true
		light.light_energy = 3.0
		light.light_color = Color.from_hsv(rng.randf(), 0.6, 1.0)
		add_child(light)
		_movers.append(light)
		_params.append({"radius": rng.randf_range(4.0, 30.0), "height": rng.randf_range(2.5, 7.0), "angle": rng.randf() * TAU, "speed": rng.randf_range(-0.6, 0.6)})
	set_time(0.0)

## Every activation starts from a freshly allocated positional shadow atlas.
## The atlas keeps each light's shadow slot between frames, and the engine
## decides when a slot may be re-assigned using wall-clock time. So after the
## zone has been active once (the harness warm-up lap), which slots the lights
## land in, and at what resolution their shadows render, depends on real frame
## timing, and the measured lap is not repeatable: two after-lap captures
## differed by up to 146/255 (S3 final review, F2). Re-allocating at the
## viewport's own size and depth format puts every activation back in the cold
## state. The cost is one allocation, which lands in a transition frame
## (activation happens mid-transition). The Viewport node's properties are
## untouched, so the harness's preset readback still holds.
func activated() -> void:
	var vp := get_viewport()
	var rid := vp.get_viewport_rid()
	RenderingServer.viewport_set_positional_shadow_atlas_size(rid, 0, vp.positional_shadow_atlas_16_bits)
	RenderingServer.viewport_set_positional_shadow_atlas_size(rid, vp.positional_shadow_atlas_size, vp.positional_shadow_atlas_16_bits)

func set_time(t_ms: float) -> void:
	var s := t_ms / 1000.0
	for i in _movers.size():
		var p: Dictionary = _params[i]
		var a: float = float(p["angle"]) + s * float(p["speed"])
		_movers[i].position = Vector3(cos(a) * float(p["radius"]), float(p["height"]), sin(a) * float(p["radius"]))

func stats() -> Dictionary:
	var omni := 0
	var spot := 0
	var shadowed := 0
	for c in get_children():
		if c is OmniLight3D:
			omni += 1
		elif c is SpotLight3D:
			spot += 1
		if (c is OmniLight3D or c is SpotLight3D) and c.shadow_enabled:
			shadowed += 1
	return {"omni": omni, "spot": spot, "shadowed": shadowed}
