extends RefCounted
## Camera pose as a pure function of time (spec §5.1, §5.3).
## - Inside a zone, the camera sweeps that zone's orbit.
## - In a transition, it eases from the previous zone's last pose to the next
##   zone's first pose.
## - Before the first zone and after the last, it holds.

const Layout := preload("res://scenes/flythrough/layout.gd")

## paths: one camera_path() Dictionary per zone, in Layout order.
static func pose_at(t_ms: float, paths: Array) -> Transform3D:
	var zones := Layout.zones()
	var t := clampf(t_ms, 0.0, Layout.lap_ms())
	for i in zones.size():
		var s: float = zones[i]["t_start_ms"]
		var e: float = zones[i]["t_end_ms"]
		if t < s:
			if i == 0:
				return zone_pose(0, paths[0], 0.0)
			var u := smoothstep(float(zones[i - 1]["t_end_ms"]), s, t)
			return zone_pose(i - 1, paths[i - 1], 1.0).interpolate_with(zone_pose(i, paths[i], 0.0), u)
		if t < e:
			return zone_pose(i, paths[i], (t - s) / (e - s))
	var last := zones.size() - 1
	return zone_pose(last, paths[last], 1.0)

## The pose at fraction u (0..1) of zone `index`'s orbit, in world space.
static func zone_pose(index: int, path: Dictionary, u: float) -> Transform3D:
	var c := Layout.center(index)
	var a := lerpf(float(path["angle_from"]), float(path["angle_to"]), u)
	var pos := c + Vector3(cos(a) * float(path["radius"]), float(path["height"]), sin(a) * float(path["radius"]))
	return Transform3D(Basis(), pos).looking_at(c + path["look"], Vector3.UP)
