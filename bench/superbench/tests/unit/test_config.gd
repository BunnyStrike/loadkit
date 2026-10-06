extends RefCounted

const Config := preload("res://harness/config.gd")
const ExitCodes := preload("res://harness/exit_codes.gd")
const MIN_ASSERTIONS := 23

func run(t) -> void:
	t.begin("config: valid")
	var good: Dictionary = Config.parse("resolution=2560x1440\npreset=high\n")
	t.eq(good["code"], ExitCodes.OK, "valid config accepted")
	t.eq(good["resolution"], Vector2i(2560, 1440), "resolution parsed")
	t.eq(good["preset"], "high", "preset parsed")

	t.begin("config: tolerated formatting")
	var loose: Dictionary = Config.parse("# comment\r\n\r\n resolution = 1280x800 \r\npreset=low")
	t.eq(loose["code"], ExitCodes.OK, "CRLF, blank lines, comments and spaces accepted")
	t.eq(loose["resolution"], Vector2i(1280, 800), "resolution parsed through whitespace")

	for bad in [
		["preset=high", "missing key resolution"],
		["resolution=1920x1080", "missing key preset"],
		["resolution=1920x1080\npreset=high\nfps=60", "unknown key fps"],
		["resolution=1920x1080\npreset=extreme", "unknown preset extreme"],
		["resolution=1920*1080\npreset=high", "malformed resolution"],
		["resolution=0x1080\npreset=high", "malformed resolution"],
		["resolution=1920x1080\npreset=high\npreset=low", "duplicate key preset"],
		["resolution 1920x1080\npreset=high", "expected key=value"],
		["", "missing key resolution"],
	]:
		t.begin("config: reject '%s'" % bad[1])
		var r: Dictionary = Config.parse(bad[0])
		t.eq(r["code"], ExitCodes.CONFIG, "exit code 2")
		t.ok(String(r["error"]).contains(bad[1]), "error names the problem (got: %s)" % r["error"])
