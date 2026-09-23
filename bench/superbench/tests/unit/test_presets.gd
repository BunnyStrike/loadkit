extends RefCounted

const Presets := preload("res://harness/presets.gd")
const MIN_ASSERTIONS := 71

func run(t) -> void:
	var loaded := {}
	for name in Presets.NAMES:
		t.begin("preset %s" % name)
		var p: Dictionary = Presets.load_preset(name)
		t.ok(not p.is_empty(), "loads")
		for key in Presets.KEYS:
			t.ok(p.has(key), "has %s" % key)
		for key in Presets.ENUMS:
			t.eq(typeof(p.get(key)), TYPE_INT, "%s resolved to an engine constant" % key)
		var vp := SubViewport.new()
		Presets.apply(p, vp)
		t.eq(Presets.verify(p, vp), "", "viewport-held settings read back")
		vp.free()
		loaded[name] = p

	t.begin("presets: ordering")
	t.ok(Presets.load_preset("extreme").is_empty(), "unknown preset -> {}")
	var atlas := Presets.NAMES.map(func(n): return loaded[n]["positional_shadow_atlas_size"])
	t.ok(_non_decreasing(atlas), "shadow atlas grows low -> ultra")
	var lod := Presets.NAMES.map(func(n): return float(loaded[n]["mesh_lod_threshold"]))
	t.ok(_non_increasing(lod), "LOD threshold shrinks (more detail) low -> ultra")

func _non_decreasing(a: Array) -> bool:
	for i in range(1, a.size()):
		if a[i] < a[i - 1]:
			return false
	return true

func _non_increasing(a: Array) -> bool:
	for i in range(1, a.size()):
		if a[i] > a[i - 1]:
			return false
	return true
