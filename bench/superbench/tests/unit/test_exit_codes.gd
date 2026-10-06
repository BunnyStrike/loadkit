extends RefCounted

const ExitCodes := preload("res://harness/exit_codes.gd")
const MIN_ASSERTIONS := 8

func run(t) -> void:
	t.begin("exit codes are the contract's values")
	t.eq(ExitCodes.OK, 0, "OK")
	t.eq(ExitCodes.INTERNAL, 1, "INTERNAL")
	t.eq(ExitCodes.CONFIG, 2, "CONFIG")
	t.eq(ExitCodes.RESOLUTION, 3, "RESOLUTION")
	t.eq(ExitCodes.FULLSCREEN, 4, "FULLSCREEN")
	t.eq(ExitCodes.VSYNC, 5, "VSYNC")
	t.eq(ExitCodes.WARMUP, 6, "WARMUP")
	t.eq(ExitCodes.RENDERER, 7, "RENDERER")
