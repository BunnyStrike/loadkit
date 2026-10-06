extends RefCounted

const Timeline := preload("res://harness/timeline.gd")
const MIN_ASSERTIONS := 16

const Z := [
	{"id": "geometry", "name": "Geometry", "t_start_ms": 1000.0, "t_end_ms": 3000.0},
	{"id": "lights", "name": "Lights", "t_start_ms": 4000.0, "t_end_ms": 6000.0},
]

func run(t) -> void:
	t.begin("timeline: zone_at")
	t.eq(Timeline.zone_at(Z, 0.0), "transition", "before the first zone")
	t.eq(Timeline.zone_at(Z, 1000.0), "geometry", "start is inclusive")
	t.eq(Timeline.zone_at(Z, 2999.9), "geometry", "inside")
	t.eq(Timeline.zone_at(Z, 3000.0), "transition", "end is exclusive")
	t.eq(Timeline.zone_at(Z, 3500.0), "transition", "between zones")
	t.eq(Timeline.zone_at(Z, 4000.0), "lights", "second zone")
	t.eq(Timeline.zone_at(Z, 9000.0), "transition", "after the lap")

	t.begin("timeline: validate")
	t.eq(Timeline.validate(Z, 7000.0), "", "well-formed zones")
	var cases := [
		[[], 7000.0, "no zones"],
		[Z, 0.0, "lap_ms"],
		[Z, 5000.0, "outside the lap"],
		[[Z[1], Z[0]], 7000.0, "out of order"],
		[[Z[0], {"id": "geometry", "name": "Dup", "t_start_ms": 4000.0, "t_end_ms": 5000.0}], 7000.0, "duplicate"],
		[[{"id": "transition", "name": "T", "t_start_ms": 0.0, "t_end_ms": 10.0}], 7000.0, "reserved"],
		[[{"id": "Geo Metry", "name": "G", "t_start_ms": 0.0, "t_end_ms": 10.0}], 7000.0, "^[a-z0-9_]+$"],
		[[{"id": "geometry", "t_start_ms": 0.0, "t_end_ms": 10.0}], 7000.0, "missing name"],
		[[{"id": "a", "name": "A", "t_start_ms": 10.0, "t_end_ms": 10.0}], 7000.0, "out of order"],
	]
	for c in cases:
		var err: String = Timeline.validate(c[0], c[1])
		t.ok(err.contains(c[2]), "rejects with '%s' (got '%s')" % [c[2], err])
