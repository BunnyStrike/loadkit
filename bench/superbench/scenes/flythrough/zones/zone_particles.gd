extends "res://scenes/flythrough/zones/zone_base.gd"
## Zone 5 — particles (spec §5.2). S3 Task 2 stub: a floor and the camera path.
## S3 Task 7 fills in the content.

func camera_path() -> Dictionary:
	return {"radius": 22.0, "height": 6.0, "angle_from": 0.0, "angle_to": 1.6, "look": Vector3(0.0, 4.0, 0.0)}

func build(rng_seed: int) -> void:
	super(rng_seed)
	add_floor(Vector2(200.0, 200.0), material(Color(0.4, 0.4, 0.42)))
