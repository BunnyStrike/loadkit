extends SceneTree
## Headless unit-test runner, invoked by tests/run.sh:
##   godot --headless --path superbench --script res://tests/run_tests.gd
## Discovers res://tests/unit/test_*.gd. Each file extends RefCounted, declares
## `const MIN_ASSERTIONS := N` and implements `func run(t) -> void`. A file that
## runs fewer assertions than it declares fails the suite: a test that silently
## stopped asserting must not read as green.

const Assert := preload("res://tests/lib/assert.gd")
const UNIT_DIR := "res://tests/unit"

func _initialize() -> void:
	## Nodes added under `root` during `_initialize()` do not receive `_ready()`
	## until the tree starts running — `_initialize()` fires before the first
	## iteration. Wait one frame so the tree is live before any test runs, so
	## a node a test adds under `root` gets `_ready()` synchronously, matching
	## production (bench.gd adds the scene from its own `_ready()`, once the
	## tree is already live).
	await process_frame
	var t = Assert.new()
	var files := Array(DirAccess.get_files_at(UNIT_DIR)).filter(
		func(f: String) -> bool: return f.begins_with("test_") and f.ends_with(".gd"))
	files.sort()
	var short := []
	for f in files:
		var path: String = UNIT_DIR.path_join(f)
		print("[SMOKE] %s" % path)
		var script: Script = load(path)
		var declared: int = script.get_script_constant_map().get("MIN_ASSERTIONS", 1)
		var before: int = t.total()
		script.new().run(t)
		var ran: int = t.total() - before
		if ran < declared:
			short.append("%s ran %d assertions but declares MIN_ASSERTIONS %d" % [path, ran, declared])
	_report(t, files.size(), short)

func _report(t, file_count: int, short: Array) -> void:
	for s in short:
		print("[FAIL] %s" % s)
	var total: int = t.total()
	if t.failed == 0 and short.is_empty() and file_count > 0:
		print("[RESULT] PASS %d/%d" % [t.passed, total])
		quit(0)
	else:
		print("[RESULT] FAIL %d/%d" % [t.passed, total])
		quit(1)
