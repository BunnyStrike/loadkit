extends RefCounted
## Assertion collector shared by every unit test. Loaded by path (no class_name).

var passed := 0
var failed := 0
## When true, failures are counted but not printed (the collector's self-test).
var quiet := false
var _ctx := ""

func begin(ctx: String) -> void:
	_ctx = ctx

func total() -> int:
	return passed + failed

func ok(cond: bool, msg: String) -> void:
	if cond:
		passed += 1
		return
	failed += 1
	if not quiet:
		print("[FAIL] %s: %s" % [_ctx, msg])

## Strict equality: the Variant TYPES must match too (1 != 1.0 here).
func eq(got: Variant, want: Variant, msg: String) -> void:
	ok(typeof(got) == typeof(want) and got == want,
		"%s (got %s, want %s)" % [msg, var_to_str(got), var_to_str(want)])

func almost_eq(got: float, want: float, eps: float, msg: String) -> void:
	ok(absf(got - want) <= eps, "%s (got %f, want %f ±%f)" % [msg, got, want, eps])
