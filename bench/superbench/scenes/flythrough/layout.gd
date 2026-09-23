extends RefCounted
## The lap layout (spec §5.2): six zones of ZONE_MS in fixed order, separated by
## TRANSITION_MS transitions, with a lead-in before the first zone and a tail after
## the last. Pure data + pure functions; flythrough.gd and the tests read it.

const ZONE_MS := 11000.0
const TRANSITION_MS := 1500.0
const ORDER := [
	["geometry", "Geometry"],
	["lights", "Lights"],
	["gi", "Global illumination"],
	["volumetrics", "Volumetrics"],
	["particles", "Particles"],
	["drawcalls", "Draw calls"],
]
const ZONE_SCRIPTS := [
	"res://scenes/flythrough/zones/zone_geometry.gd",
	"res://scenes/flythrough/zones/zone_lights.gd",
	"res://scenes/flythrough/zones/zone_gi.gd",
	"res://scenes/flythrough/zones/zone_volumetrics.gd",
	"res://scenes/flythrough/zones/zone_particles.gd",
	"res://scenes/flythrough/zones/zone_drawcalls.gd",
]
## Zone centres lie along +X, ZONE_SPACING apart. Isolation is guaranteed by
## visibility: only the active zone is visible (flythrough.gd). The spacing is a
## backstop only: it exceeds the camera's far plane, but a camera at a transition
## midpoint is ZONE_SPACING / 2 = 200 m from both neighbours, inside that plane.
const ZONE_SPACING := 400.0
const CAMERA_FAR := 250.0

static func lap_ms() -> float:
	return TRANSITION_MS + ORDER.size() * (ZONE_MS + TRANSITION_MS)

static func zones() -> Array:
	var out := []
	for i in ORDER.size():
		var start := TRANSITION_MS + i * (ZONE_MS + TRANSITION_MS)
		out.append({"id": ORDER[i][0], "name": ORDER[i][1], "t_start_ms": start, "t_end_ms": start + ZONE_MS})
	return out

static func center(index: int) -> Vector3:
	return Vector3(index * ZONE_SPACING, 0.0, 0.0)

## Index of the zone whose content and environment are active at t_ms. The switch
## happens at the START of each transition, the moment the previous zone ends:
## - Whatever a switch costs lands in a transition frame, which counts toward the
##   headline and never toward a zone's statistics.
## - The zone gets the whole 1.5 s transition to settle (SDFGI, fog history,
##   particle fill) before its statistics begin.
## The operator's S4 decision (2026-09-23) was to cut switch cost; see
## docs/superpowers/plans/2026-09-23-superbench-s4a.md.
static func active_index(t_ms: float) -> int:
	var z := zones()
	for i in range(z.size() - 1, -1, -1):
		if t_ms >= float(z[i]["t_start_ms"]) - TRANSITION_MS:
			return i
	return 0
