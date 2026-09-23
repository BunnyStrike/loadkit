extends Node3D
## The superbench flythrough: six zones laid out along +X (layout.gd) and one
## time-driven camera (camera_rig.gd). Only the active zone is visible, and the
## camera renders with that zone's environment and camera attributes. Both switch
## at the midpoint of a transition (Layout.active_index).
##
## Scene API (CONTRACT.md "Scene API"): get_zones(), get_lap_ms(), set_time(t_ms).
## Determinism (spec §5.3):
## - Every pose is a pure function of t_ms.
## - Each zone is built from its own fixed seed.
## - Everything is built in _ready() and nothing streams in later; afterwards
##   only `visible` changes.

const Layout := preload("res://scenes/flythrough/layout.gd")
const CameraRig := preload("res://scenes/flythrough/camera_rig.gd")
const SEED := 20260922

var _camera: Camera3D
var _zones: Array[Node3D] = []
var _paths: Array = []
var _active := -1

func _ready() -> void:
	_camera = Camera3D.new()
	_camera.name = "Camera"
	_camera.current = true
	_camera.far = Layout.CAMERA_FAR
	add_child(_camera)
	for i in Layout.ZONE_SCRIPTS.size():
		var zone: Node3D = load(Layout.ZONE_SCRIPTS[i]).new()
		zone.name = Layout.ORDER[i][0]
		zone.position = Layout.center(i)
		add_child(zone)
		zone.build(SEED + i)
		_zones.append(zone)
		_paths.append(zone.camera_path())
	set_time(0.0)

func get_zones() -> Array:
	return Layout.zones()

func get_lap_ms() -> float:
	return Layout.lap_ms()

func set_time(t_ms: float) -> void:
	var t := clampf(t_ms, 0.0, Layout.lap_ms())
	_camera.transform = CameraRig.pose_at(t, _paths)
	var index := Layout.active_index(t)
	if index != _active:
		_activate(index)
	# Only the active zone animates. Hidden zones cost nothing mid-lap, and a zone
	# is re-posed in the same call that activates it, so what you see is always a
	# pure function of t.
	_zones[index].set_time(t)

## The camera plus the active zone's moving content. A hidden zone is not
## observable, so its stale pose is deliberately left out.
func state_snapshot() -> Dictionary:
	var out := {"Camera": _camera.transform, "active": _active}
	out.merge(_zones[_active].snapshot())
	return out

func _activate(index: int) -> void:
	_active = index
	for i in _zones.size():
		_zones[i].visible = i == index
	_camera.environment = _zones[index].environment()
	_camera.attributes = _zones[index].camera_attributes()
	_zones[index].activated()
