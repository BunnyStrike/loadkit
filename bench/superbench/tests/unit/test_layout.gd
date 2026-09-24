extends RefCounted

const Layout := preload("res://scenes/flythrough/layout.gd")
const Timeline := preload("res://harness/timeline.gd")
const MIN_ASSERTIONS := 15

func run(t) -> void:
	var z: Array = Layout.zones()
	t.begin("layout: zones")
	t.eq(z.size(), 6, "six zones")
	t.eq(z.map(func(x): return x["id"]), ["geometry", "lights", "gi", "volumetrics", "particles", "drawcalls"], "fixed order (spec §5.2)")
	for i in z.size():
		t.almost_eq(float(z[i]["t_end_ms"]) - float(z[i]["t_start_ms"]), 11000.0, 0.001, "zone %s lasts 11 s" % z[i]["id"])
	t.almost_eq(Layout.lap_ms(), 76500.0, 0.001, "lap = lead-in + 6 x (zone + transition)")
	t.eq(Timeline.validate(z, Layout.lap_ms()), "", "zones valid for the lap")

	t.begin("layout: active zone switches at the START of each transition")
	t.eq(Layout.active_index(0.0), 0, "lead-in shows zone 0")
	t.eq([Layout.active_index(12499.0), Layout.active_index(12500.0)], [0, 1], "switch at 14000 - 1500, the moment zone 0 ends")
	t.eq(Layout.active_index(Layout.lap_ms()), 5, "tail shows the last zone")

	t.begin("layout: isolation + script order")
	t.ok(Layout.ZONE_SPACING > Layout.CAMERA_FAR, "backstop: zone spacing exceeds the far plane (visibility toggling is what isolates zones)")
	var ok_paths := true
	for i in Layout.ORDER.size():
		ok_paths = ok_paths and String(Layout.ZONE_SCRIPTS[i]).ends_with("zone_%s.gd" % Layout.ORDER[i][0])
	t.ok(ok_paths, "ZONE_SCRIPTS follow ORDER")
