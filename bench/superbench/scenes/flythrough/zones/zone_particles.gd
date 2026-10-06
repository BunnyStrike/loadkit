extends "res://scenes/flythrough/zones/zone_base.gd"
## Zone 5 — particles (spec §5.2): fill rate and overdraw.
## Content: several GPU particle emitters of large, additive, unshaded billboards
## stacked in front of the camera.
##
## Determinism (spec §5.3):
## - Each emitter uses a fixed seed.
## - Each emitter simulates at a fixed internal rate, interpolated for display.
## - Emitter TRANSFORMS are a function of time.
## - Emitters restart each time the zone becomes active, so every lap starts from
##   the same particle state. Restarts are staggered, one emitter per frame, so
##   the switch cost is spread over EMITTERS frames rather than landing on one.
## - The restart schedule, like the particle simulation itself (S3 spec §5.3),
##   advances per frame after activation, not by t_ms alone: each set_time() CALL
##   restarts the next queued emitter, so which emitters have restarted by a given
##   t_ms depends on how many frames have elapsed since activated(), not on t_ms
##   itself. Every emitter POSE is still a pure function of t_ms — only the
##   internal particle state (what has and hasn't restarted) is frame-driven.
## - The zone contract's purity test covers poses, not particle state.
##   Particle-state determinism is covered separately, by
##   tests/pixel_determinism.sh, which runs at a fixed simulated frame rate.
##
## The content counts below are tuning knobs (S3 Task 10); never vary them per preset.

const EMITTERS := 6
const AMOUNT := 12000
const LIFETIME := 4.0
## The zone activates 1.5 s before it starts (layout.gd switches at the transition
## start). 2.5 s of preprocess plus that 1.5 s of real simulation reaches one full
## LIFETIME by zone start for the emitter restarted on activation. Because
## restarts are staggered one per frame, the later emitters reach it up to
## EMITTERS - 1 frames short of zone start. Even the first is at about 60 % of
## the old preprocess cost.
const PREPROCESS := 2.5
const EMITTER_RING := 8.0

var _emitters: Array[GPUParticles3D] = []
var _next_restart := EMITTERS

func camera_path() -> Dictionary:
	return {"radius": 22.0, "height": 6.0, "angle_from": 0.0, "angle_to": 1.6, "look": Vector3(0.0, 4.0, 0.0)}

func build(rng_seed: int) -> void:
	super(rng_seed)
	var rng := RandomNumberGenerator.new()
	rng.seed = rng_seed
	_env.background_mode = Environment.BG_COLOR
	_env.background_color = Color(0.02, 0.02, 0.03)
	add_floor(Vector2(120.0, 120.0), material(Color(0.12, 0.12, 0.14)))
	var quad_mat := StandardMaterial3D.new()
	quad_mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	quad_mat.blend_mode = BaseMaterial3D.BLEND_MODE_ADD
	quad_mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	quad_mat.billboard_mode = BaseMaterial3D.BILLBOARD_PARTICLES
	quad_mat.vertex_color_use_as_albedo = true
	quad_mat.albedo_color = Color(1.0, 1.0, 1.0, 0.35)
	var quad := QuadMesh.new()
	quad.size = Vector2(1.5, 1.5)
	quad.material = quad_mat
	for i in EMITTERS:
		var pm := ParticleProcessMaterial.new()
		pm.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_BOX
		pm.emission_box_extents = Vector3(5.0, 0.5, 5.0)
		pm.direction = Vector3(0.0, 1.0, 0.0)
		pm.spread = 25.0
		pm.initial_velocity_min = 2.0
		pm.initial_velocity_max = 6.0
		pm.gravity = Vector3(0.0, -0.8, 0.0)
		pm.scale_min = 0.6
		pm.scale_max = 1.6
		pm.color = Color.from_hsv(rng.randf(), 0.7, 1.0)
		var p := GPUParticles3D.new()
		p.name = "Emitter_%d" % i
		p.amount = AMOUNT
		p.lifetime = LIFETIME
		p.use_fixed_seed = true
		p.seed = rng_seed * 16 + i
		p.fixed_fps = 30
		p.interpolate = true
		p.preprocess = PREPROCESS
		p.process_material = pm
		p.draw_pass_1 = quad
		p.visibility_aabb = AABB(Vector3(-20.0, -2.0, -20.0), Vector3(40.0, 30.0, 40.0))
		add_child(p)
		_emitters.append(p)
		_movers.append(p)
	set_time(0.0)

func activated() -> void:
	_next_restart = 0

func set_time(t_ms: float) -> void:
	if _next_restart < _emitters.size():
		_emitters[_next_restart].restart()
		_next_restart += 1
	var s := t_ms / 1000.0
	for i in _movers.size():
		var a := TAU * float(i) / float(EMITTERS) + s * 0.15
		_movers[i].position = Vector3(cos(a) * EMITTER_RING, 0.0, sin(a) * EMITTER_RING)

func stats() -> Dictionary:
	var fixed := true
	var total := 0
	var additive := true
	for p in _emitters:
		fixed = fixed and p.use_fixed_seed
		total += p.amount
		var m := (p.draw_pass_1 as QuadMesh).material as StandardMaterial3D
		additive = additive and m.blend_mode == BaseMaterial3D.BLEND_MODE_ADD and m.shading_mode == BaseMaterial3D.SHADING_MODE_UNSHADED
	return {"emitters": _emitters.size(), "fixed_seed": fixed, "particles": total, "additive": additive}
