extends RefCounted

const Layout := preload("res://scenes/flythrough/layout.gd")
const CameraRig := preload("res://scenes/flythrough/camera_rig.gd")
const MIN_ASSERTIONS := 21

func _paths() -> Array:
	var out := []
	for i in 6:
		out.append({"radius": 30.0, "height": 10.0, "angle_from": 0.0, "angle_to": 1.0, "look": Vector3(0.0, 2.0, 0.0)})
	return out

func _close(a: Transform3D, b: Transform3D) -> bool:
	return a.origin.distance_to(b.origin) < 0.05 and a.basis.z.distance_to(b.basis.z) < 0.01

func run(t) -> void:
	var p := _paths()
	var z: Array = Layout.zones()
	t.begin("camera rig: purity")
	t.ok(CameraRig.pose_at(5000.0, p) == CameraRig.pose_at(5000.0, p), "same time, same pose")

	t.begin("camera rig: continuity at every zone boundary")
	for i in z.size():
		var s: float = z[i]["t_start_ms"]
		var e: float = z[i]["t_end_ms"]
		t.ok(_close(CameraRig.pose_at(s - 0.01, p), CameraRig.pose_at(s + 0.01, p)), "no jump entering %s" % z[i]["id"])
		t.ok(_close(CameraRig.pose_at(e - 0.01, p), CameraRig.pose_at(e + 0.01, p)), "no jump leaving %s" % z[i]["id"])

	t.begin("camera rig: inside a zone the camera orbits that zone's centre")
	for i in z.size():
		var mid := (float(z[i]["t_start_ms"]) + float(z[i]["t_end_ms"])) / 2.0
		var pos := CameraRig.pose_at(mid, p).origin - Layout.center(i)
		t.almost_eq(Vector2(pos.x, pos.z).length(), 30.0, 0.001, "orbit radius around %s" % z[i]["id"])

	t.begin("camera rig: clamps outside the lap")
	t.ok(CameraRig.pose_at(-100.0, p) == CameraRig.pose_at(0.0, p), "before the lap = lap start")
	t.ok(CameraRig.pose_at(Layout.lap_ms() + 100.0, p) == CameraRig.pose_at(Layout.lap_ms(), p), "after the lap = lap end")
