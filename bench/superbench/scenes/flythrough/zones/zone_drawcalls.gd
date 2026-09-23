extends "res://scenes/flythrough/zones/zone_base.gd"
## Zone 6 — drawcalls (spec §5.2). S3 Task 2 stub: a floor and the camera path.
## S3 Task 8 fills in the content.

func camera_path() -> Dictionary:
	return {"radius": 52.0, "height": 16.0, "angle_from": 0.4, "angle_to": 2.6, "look": Vector3(0.0, 1.0, 0.0)}

func build(rng_seed: int) -> void:
	super(rng_seed)
	add_floor(Vector2(200.0, 200.0), material(Color(0.4, 0.4, 0.42)))
