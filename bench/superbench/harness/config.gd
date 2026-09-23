extends RefCounted
## Parses superbench.cfg (CONTRACT.md "Input"). Pure: text in, verdict out.
## Unknown keys are an error, never ignored: a typo must not silently run the
## wrong configuration.

const ExitCodes := preload("res://harness/exit_codes.gd")
const PRESETS := ["low", "medium", "high", "ultra"]
const REQUIRED := ["resolution", "preset"]
const MAX_DIMENSION := 16384

## Returns {code, error, resolution: Vector2i, preset: String}.
static func parse(text: String) -> Dictionary:
	var out := {"code": ExitCodes.OK, "error": "", "resolution": Vector2i.ZERO, "preset": ""}
	var seen := {}
	var lines := text.replace("\r\n", "\n").split("\n")
	for i in lines.size():
		var line := lines[i].strip_edges()
		if line == "" or line.begins_with("#"):
			continue
		var sep := line.find("=")
		if sep <= 0:
			return _fail(out, "line %d: expected key=value, got '%s'" % [i + 1, line])
		var key := line.substr(0, sep).strip_edges()
		var value := line.substr(sep + 1).strip_edges()
		if not REQUIRED.has(key):
			return _fail(out, "unknown key %s" % key)
		if seen.has(key):
			return _fail(out, "duplicate key %s" % key)
		seen[key] = true
		if key == "resolution":
			var res := parse_resolution(value)
			if res == Vector2i.ZERO:
				return _fail(out, "malformed resolution '%s' (want WIDTHxHEIGHT)" % value)
			out["resolution"] = res
		else:
			if not PRESETS.has(value):
				return _fail(out, "unknown preset %s (want low|medium|high|ultra)" % value)
			out["preset"] = value
	for key in REQUIRED:
		if not seen.has(key):
			return _fail(out, "missing key %s" % key)
	return out

## "2560x1440" -> Vector2i(2560, 1440); Vector2i.ZERO when malformed.
static func parse_resolution(s: String) -> Vector2i:
	var parts := s.split("x")
	if parts.size() != 2 or not parts[0].is_valid_int() or not parts[1].is_valid_int():
		return Vector2i.ZERO
	var w := parts[0].to_int()
	var h := parts[1].to_int()
	if w <= 0 or h <= 0 or w > MAX_DIMENSION or h > MAX_DIMENSION:
		return Vector2i.ZERO
	return Vector2i(w, h)

static func _fail(out: Dictionary, msg: String) -> Dictionary:
	out["code"] = ExitCodes.CONFIG
	out["error"] = "config: " + msg
	return out
