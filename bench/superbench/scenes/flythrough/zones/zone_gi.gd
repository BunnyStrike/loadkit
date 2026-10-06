extends "res://scenes/flythrough/zones/zone_base.gd"
## Zone 3 — gi (spec §5.2): global illumination + reflections.
## Content: SDFGI over a ring of brightly coloured, open rooms; emissive panels
## and orbiting emissive orbs; a glossy metallic floor for SSR; and a box-projected
## reflection probe. The preset's SDFGI ray count and SSR roughness quality scale
## the cost.
##
## Determinism (spec §5.3): only the orbs move, and nothing baked may see them.
## - SDFGI voxelizes static geometry only when a cascade is created or scrolls, so
##   an orb left at the default GI_MODE_STATIC would be baked wherever it was at
##   that moment. Orbs are GI_MODE_DISABLED instead.
## - The UPDATE_ONCE probe re-renders whenever the zone becomes visible. Orbs and
##   their lights sit on ORB_LAYER, which the probe's cull_mask excludes, so the
##   capture holds static content only.
## - Moving light still reaches the GI: each orb carries an unshadowed omni light,
##   and SDFGI treats dynamic lights correctly every frame.
## The content counts below are tuning knobs (S3 Task 10); never vary them per preset.

const ROOMS := 6
const EMISSIVE_PANELS := 12
const ORBS := 6
const ROOM_RING := 30.0
const PANEL_RING := 18.0
const ORB_RING := 12.0
## Render layer 11: the moving orbs and their lights, kept out of the probe.
const ORB_LAYER := 1 << 10

func camera_path() -> Dictionary:
	return {"radius": 24.0, "height": 7.0, "angle_from": 0.0, "angle_to": 1.8, "look": Vector3(0.0, 3.0, 0.0)}

func build(rng_seed: int) -> void:
	super(rng_seed)
	var rng := RandomNumberGenerator.new()
	rng.seed = rng_seed
	_env.sdfgi_enabled = true
	_env.sdfgi_use_occlusion = true
	_env.ssr_enabled = true
	add_sun(Vector3(-25.0, 60.0, 0.0), 1.3)
	add_floor(Vector2(140.0, 140.0), material(Color(0.2, 0.2, 0.22), 0.08, 0.85))
	var wall := BoxMesh.new()
	wall.size = Vector3(10.0, 6.0, 0.5)
	var wall_offsets := [Vector3(0.0, 3.0, -5.0), Vector3(-5.0, 3.0, 0.0), Vector3(5.0, 3.0, 0.0)]
	var wall_turns := [0.0, PI / 2.0, PI / 2.0]
	for i in ROOMS:
		var a := TAU * float(i) / float(ROOMS)
		var room := Node3D.new()
		room.name = "Room_%d" % i
		room.position = Vector3(cos(a) * ROOM_RING, 0.0, sin(a) * ROOM_RING)
		room.rotation = Vector3(0.0, -a + PI / 2.0, 0.0)  # the open side faces the centre
		add_child(room)
		var mat := material(Color.from_hsv(float(i) / float(ROOMS), 0.75, 0.9))
		for w in 3:
			var mi := MeshInstance3D.new()
			mi.name = "Wall_%d" % w
			mi.mesh = wall
			mi.material_override = mat
			mi.position = wall_offsets[w]
			mi.rotation = Vector3(0.0, wall_turns[w], 0.0)
			room.add_child(mi)
	var panel := BoxMesh.new()
	panel.size = Vector3(3.0, 2.0, 0.2)
	for i in EMISSIVE_PANELS:
		var mi := MeshInstance3D.new()
		mi.name = "Panel_%02d" % i
		mi.mesh = panel
		mi.material_override = emissive(Color.from_hsv(rng.randf(), 0.8, 1.0), 4.0)
		var a := TAU * (float(i) + 0.5) / float(EMISSIVE_PANELS)
		mi.position = Vector3(cos(a) * PANEL_RING, 2.5, sin(a) * PANEL_RING)
		mi.rotation = Vector3(0.0, -a, 0.0)
		add_child(mi)
	var probe := ReflectionProbe.new()
	probe.name = "Probe"
	probe.size = Vector3(90.0, 24.0, 90.0)
	probe.position = Vector3(0.0, 8.0, 0.0)
	probe.box_projection = true
	probe.update_mode = ReflectionProbe.UPDATE_ONCE
	probe.cull_mask = 0xFFFFF & ~ORB_LAYER
	# A probe renders with the World3D environment, not Camera3D.environment. This
	# scene has no WorldEnvironment, so the capture never sees the zone's procedural
	# sky, and the default AMBIENT_ENVIRONMENT would hand everything inside the box
	# the capture's (empty) ambient. Instead: interior (the capture has no sky to
	# contribute anyway) with a fixed ambient colour close to the procedural sky's
	# average tone, which is a constant and so cannot vary run to run.
	probe.interior = true
	probe.ambient_mode = ReflectionProbe.AMBIENT_COLOR
	probe.ambient_color = Color(0.45, 0.5, 0.58)
	probe.ambient_color_energy = 1.0
	add_child(probe)
	var orb := SphereMesh.new()
	orb.radius = 1.2
	orb.height = 2.4
	for i in ORBS:
		var mi := MeshInstance3D.new()
		mi.name = "Orb_%d" % i
		mi.mesh = orb
		var color := Color.from_hsv(float(i) / float(ORBS), 0.6, 1.0)
		mi.material_override = emissive(color, 6.0)
		mi.gi_mode = GeometryInstance3D.GI_MODE_DISABLED
		mi.layers = ORB_LAYER
		var light := OmniLight3D.new()
		light.name = "Light"  # moves with its orb; not a mover itself
		light.light_color = color
		light.light_energy = 2.0
		light.omni_range = 10.0
		light.shadow_enabled = false
		light.layers = ORB_LAYER
		mi.add_child(light)
		add_child(mi)
		_movers.append(mi)
	set_time(0.0)

func set_time(t_ms: float) -> void:
	var s := t_ms / 1000.0
	for i in _movers.size():
		var a := TAU * float(i) / float(ORBS) + s * 0.4
		_movers[i].position = Vector3(cos(a) * ORB_RING, 3.0 + sin(s + float(i)), sin(a) * ORB_RING)

func stats() -> Dictionary:
	var probes := 0
	var glowing := 0
	for c in get_children():
		if c is ReflectionProbe:
			probes += 1
		elif c is MeshInstance3D and c.material_override is StandardMaterial3D and c.material_override.emission_enabled:
			glowing += 1
	return {"sdfgi": _env.sdfgi_enabled, "ssr": _env.ssr_enabled, "probes": probes, "emissive": glowing}
