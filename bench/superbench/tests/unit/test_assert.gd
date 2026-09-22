extends RefCounted
## Self-test: the collector must count failures, or every other test is meaningless.

const Assert := preload("res://tests/lib/assert.gd")
const MIN_ASSERTIONS := 4

func run(t) -> void:
	t.begin("assert self-test")
	var inner = Assert.new()
	inner.quiet = true
	inner.eq(1, 1, "equal ints")
	inner.eq(1, 1.0, "int vs float must NOT be equal")
	inner.almost_eq(1.0, 1.05, 0.1, "within eps")
	inner.ok(false, "false fails")
	t.eq(inner.passed, 2, "collector counts passes")
	t.eq(inner.failed, 2, "collector counts failures (int-vs-float is a failure)")
	t.eq(inner.total(), 4, "total = passed + failed")
	t.ok(true, "ok(true) passes")
