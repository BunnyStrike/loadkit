extends RefCounted

const Zone := preload("res://scenes/flythrough/zones/zone_particles.gd")
const MIN_ASSERTIONS := 6

func run(t) -> void:
	var root: Window = (Engine.get_main_loop() as SceneTree).root
	var z: Node3D = Zone.new()
	root.add_child(z)
	z.build(7)
	var st: Dictionary = z.stats()
	t.begin("zone particles: content (spec §5.2 — GPU particles, stacked transparency; §5.3 fixed seeds)")
	t.eq(st["emitters"], Zone.EMITTERS, "every emitter built")
	t.ok(st["fixed_seed"], "every emitter uses a fixed seed")
	t.eq(st["particles"], Zone.EMITTERS * Zone.AMOUNT, "particle budget as specified")
	t.ok(st["additive"], "additive, unshaded billboards (stacked transparency)")
	for c in z.get_children():
		if c is GPUParticles3D:
			c.emitting = false
	z.activated()
	z.set_time(1000.0)
	var running := 0
	for c in z.get_children():
		if c is GPUParticles3D and c.emitting:
			running += 1
	t.eq(running, 1, "restarts are staggered: one emitter per frame")
	for f in Zone.EMITTERS - 1:
		z.set_time(1000.0 + float(f + 1))
	var emitting := true
	for c in z.get_children():
		if c is GPUParticles3D:
			emitting = emitting and c.emitting
	t.ok(emitting, "after EMITTERS frames every emitter is running")
	z.free()
