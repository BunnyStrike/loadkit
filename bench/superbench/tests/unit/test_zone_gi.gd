extends RefCounted

const Zone := preload("res://scenes/flythrough/zones/zone_gi.gd")
const MIN_ASSERTIONS := 5

func run(t) -> void:
	var root: Window = (Engine.get_main_loop() as SceneTree).root
	var z: Node3D = Zone.new()
	root.add_child(z)
	z.build(7)
	var st: Dictionary = z.stats()
	t.begin("zone gi: content (spec §5.2 — SDFGI, reflection probes, SSR)")
	t.ok(st["sdfgi"], "SDFGI enabled")
	t.ok(st["ssr"], "SSR enabled")
	t.ok(st["probes"] >= 1, "at least one reflection probe")
	t.eq(st["emissive"], Zone.EMISSIVE_PANELS + Zone.ORBS, "emissive panels + orbs light the scene")
	t.ok(not z.environment().volumetric_fog_enabled, "no volumetric fog here")
	z.free()
