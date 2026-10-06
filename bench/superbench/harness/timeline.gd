extends RefCounted
## Zone timeline (spec §5.2). Zones are [{id, name, t_start_ms, t_end_ms}],
## half-open [start, end), ordered, non-overlapping. Time outside every zone is
## a transition: excluded from zone statistics, included in the headline.

const TRANSITION := "transition"

static func zone_at(zones: Array, t_ms: float) -> String:
	for z in zones:
		if t_ms >= float(z["t_start_ms"]) and t_ms < float(z["t_end_ms"]):
			return String(z["id"])
	return TRANSITION

## "" when the zones are well-formed for a lap of lap_ms; otherwise the first problem.
static func validate(zones: Array, lap_ms: float) -> String:
	if lap_ms <= 0.0:
		return "lap_ms must be > 0 (got %s)" % lap_ms
	if zones.is_empty():
		return "scene declares no zones"
	var id_re := RegEx.create_from_string("^[a-z0-9_]+$")
	var seen := {}
	var prev_end := 0.0
	for z in zones:
		for k in ["id", "name", "t_start_ms", "t_end_ms"]:
			if not z.has(k):
				return "zone missing %s" % k
		var id := String(z["id"])
		if id == TRANSITION:
			return "zone id '%s' is reserved" % id
		if id_re.search(id) == null:
			return "zone id '%s' must match ^[a-z0-9_]+$" % id
		if seen.has(id):
			return "duplicate zone id %s" % id
		seen[id] = true
		var s := float(z["t_start_ms"])
		var e := float(z["t_end_ms"])
		if s < prev_end or e <= s:
			return "zone %s [%s, %s) is out of order or empty" % [id, s, e]
		if e > lap_ms:
			return "zone %s ends at %s, outside the lap of %s ms" % [id, e, lap_ms]
		prev_end = e
	return ""
