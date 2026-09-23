extends RefCounted

const FrameTimer := preload("res://harness/frame_timer.gd")
const MIN_ASSERTIONS := 16

func run(t) -> void:
	t.begin("frame timer: recording")
	var ft = FrameTimer.new()
	ft.start(1_000_000)
	ft.record(1_016_000, 5.0, "a")
	ft.record(1_050_000, NAN, "transition")
	t.eq(ft.count(), 2, "two frames")
	t.almost_eq(ft.t_ms[0], 16.0, 1e-9, "t_ms is time since start")
	t.almost_eq(ft.frametime_ms[0], 16.0, 1e-9, "first frametime runs from start()")
	t.almost_eq(ft.t_ms[1], 50.0, 1e-9, "t_ms advances")
	t.almost_eq(ft.frametime_ms[1], 34.0, 1e-9, "frametime = interval between frame ends")
	t.almost_eq(ft.gpu_ms[0], 5.0, 1e-9, "gpu kept")
	t.ok(is_nan(ft.gpu_ms[1]), "missing gpu is NAN")
	t.eq(ft.zone[1], "transition", "zone label kept")
	t.almost_eq(ft.measured_ms(), 50.0, 1e-9, "measured_ms = last t_ms")
	t.almost_eq(ft.elapsed_ms(1_100_000), 100.0, 1e-9, "elapsed since start")
	ft.start(2_000_000)
	t.eq(ft.count(), 0, "start() clears")

	t.begin("frame timer: summarize")
	var zones := [{"id": "a", "name": "A", "t_start_ms": 0.0, "t_end_ms": 1.0},
		{"id": "b", "name": "B", "t_start_ms": 1.0, "t_end_ms": 2.0},
		{"id": "c", "name": "C", "t_start_ms": 2.0, "t_end_ms": 3.0}]
	var s: Array = FrameTimer.summarize(zones,
		PackedFloat64Array([10.0, 30.0, 5.0, 20.0]), PackedStringArray(["a", "a", "transition", "b"]))
	t.eq(s[0], {"id": "a", "frames": 2, "avg_fps": 50.0}, "a: 1000*2/40")
	t.eq(s[1], {"id": "b", "frames": 1, "avg_fps": 50.0}, "b: 1000*1/20, transition excluded")
	t.eq(s[2]["frames"], 0, "zone with no frames reports 0 frames")
	t.eq(s[2]["avg_fps"], 0.0, "c: zero frames, zero avg_fps")
	t.eq(s.size(), 3, "one entry per declared zone, in order")
