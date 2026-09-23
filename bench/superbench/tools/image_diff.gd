extends SceneTree
## Compares two PNGs pixel by pixel (RGB):
##   godot --headless --path superbench --script res://tools/image_diff.gd -- <a.png> <b.png> [--max-diff=<n>]
## Prints the number of differing pixels and the largest channel difference.
## Exits 0 when the max channel diff is <= n (--max-diff, default 0, i.e.
## byte-identical), 1 when it exceeds n, 2 when the images can't be compared.

func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	var max_diff_allowed := 0
	var positional: Array = []
	for arg in args:
		if arg.begins_with("--max-diff="):
			max_diff_allowed = int(arg.substr(11))
		else:
			positional.append(arg)
	if positional.size() != 2:
		printerr("usage: image_diff.gd -- <a.png> <b.png> [--max-diff=<n>]")
		quit(2)
		return
	var a := Image.load_from_file(positional[0])
	var b := Image.load_from_file(positional[1])
	if a == null or b == null or a.get_size() != b.get_size():
		printerr("image_diff: cannot compare %s and %s" % [positional[0], positional[1]])
		quit(2)
		return
	a.convert(Image.FORMAT_RGBA8)
	b.convert(Image.FORMAT_RGBA8)
	var da := a.get_data()
	var db := b.get_data()
	var differing := 0
	var max_diff := 0
	for i in range(0, da.size(), 4):
		var d := maxi(maxi(absi(da[i] - db[i]), absi(da[i + 1] - db[i + 1])), absi(da[i + 2] - db[i + 2]))
		if d > 0:
			differing += 1
			max_diff = maxi(max_diff, d)
	print("image_diff: %d differing pixels, max channel diff %d" % [differing, max_diff])
	quit(0 if max_diff <= max_diff_allowed else 1)
