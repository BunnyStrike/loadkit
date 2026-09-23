extends RefCounted

const Zone := preload("res://scenes/flythrough/zones/zone_gi.gd")
const MIN_ASSERTIONS := 13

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

	# Spec §5.3: what you see must be a pure function of time. SDFGI bakes static
	# geometry where it is when a cascade (re)voxelizes, and an UPDATE_ONCE probe
	# captures whatever is visible when the zone activates, so the moving orbs must
	# be invisible to both. Moving light reaches the GI through dynamic omni lights.
	t.begin("zone gi: moving orbs stay out of baked state (spec §5.3)")
	var probe: ReflectionProbe = z.get_node("Probe")
	var orbs: Array = z.snapshot().keys()
	t.eq(orbs.size(), Zone.ORBS, "only the orbs move")
	var gi_off := true
	var own_layer := true
	var lit := true
	for n in orbs:
		var orb: MeshInstance3D = z.get_node(NodePath(n))
		gi_off = gi_off and orb.gi_mode == GeometryInstance3D.GI_MODE_DISABLED
		own_layer = own_layer and orb.layers == Zone.ORB_LAYER
		var light: OmniLight3D = orb.get_node_or_null("Light") as OmniLight3D
		lit = lit and light != null and not light.shadow_enabled \
			and light.light_color == (orb.material_override as StandardMaterial3D).emission \
			and light.layers == Zone.ORB_LAYER
	t.ok(gi_off, "orbs are not voxelized by SDFGI (gi_mode disabled)")
	t.ok(own_layer, "orbs sit on their own render layer")
	t.ok(lit, "each orb carries an unshadowed omni light of its colour, on the orb layer")
	t.eq(probe.cull_mask & Zone.ORB_LAYER, 0, "the reflection probe does not capture the orb layer")
	t.ok(probe.cull_mask & 1 != 0, "the reflection probe still captures the static scene")

	# M5: a probe renders with the World3D environment, not Camera3D.environment,
	# so it never sees this zone's sky; it gets an explicit ambient instead.
	t.begin("zone gi: probe ambient does not depend on a missing environment")
	t.eq(probe.ambient_mode, ReflectionProbe.AMBIENT_COLOR, "probe uses its own ambient colour")
	t.ok(probe.interior, "probe is interior: its capture has no sky to sample")
	z.free()
