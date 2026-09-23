extends RefCounted
## Render-quality presets (spec §5.4). Data lives in presets.cfg; this file turns
## it into engine calls. Enum keys store the constant's SUFFIX and resolve via
## ClassDB, so a typo fails loudly ({}), never silently picks the wrong integer.

const PATH := "res://harness/presets.cfg"
const NAMES := ["low", "medium", "high", "ultra"]
const KEYS := [
	"positional_shadow_atlas_size", "directional_shadow_size", "soft_shadow_quality",
	"sdfgi_ray_count", "ssao_quality", "ssao_half_size", "ssr_roughness_quality",
	"volumetric_fog_size", "volumetric_fog_depth", "mesh_lod_threshold", "msaa_3d",
]
## key -> [class, constant prefix]
const ENUMS := {
	"soft_shadow_quality": ["RenderingServer", "SHADOW_QUALITY_"],
	"sdfgi_ray_count": ["RenderingServer", "ENV_SDFGI_RAY_COUNT_"],
	"ssao_quality": ["RenderingServer", "ENV_SSAO_QUALITY_"],
	"ssr_roughness_quality": ["RenderingServer", "ENV_SSR_ROUGHNESS_QUALITY_"],
	"msaa_3d": ["Viewport", "MSAA_"],
}
## SSAO knobs no preset varies: Godot's own project-setting defaults.
const SSAO_ADAPTIVE_TARGET := 0.5
const SSAO_BLUR_PASSES := 2
const SSAO_FADEOUT_FROM := 50.0
const SSAO_FADEOUT_TO := 300.0

static func load_preset(preset_name: String) -> Dictionary:
	if not NAMES.has(preset_name):
		return {}
	var cfg := ConfigFile.new()
	if cfg.load(PATH) != OK or not cfg.has_section(preset_name):
		return {}
	var out := {}
	for key in KEYS:
		if not cfg.has_section_key(preset_name, key):
			return {}
		var v = cfg.get_value(preset_name, key)
		if ENUMS.has(key):
			var cls: String = ENUMS[key][0]
			var constant: String = ENUMS[key][1] + str(v)
			if not ClassDB.class_has_integer_constant(cls, constant):
				return {}
			v = ClassDB.class_get_integer_constant(cls, constant)
		out[key] = v
	return out

static func apply(p: Dictionary, viewport: Viewport) -> void:
	viewport.positional_shadow_atlas_size = p["positional_shadow_atlas_size"]
	viewport.mesh_lod_threshold = p["mesh_lod_threshold"]
	viewport.msaa_3d = p["msaa_3d"]
	RenderingServer.directional_shadow_atlas_set_size(p["directional_shadow_size"], true)
	RenderingServer.positional_soft_shadow_filter_set_quality(p["soft_shadow_quality"])
	RenderingServer.directional_soft_shadow_filter_set_quality(p["soft_shadow_quality"])
	RenderingServer.environment_set_sdfgi_ray_count(p["sdfgi_ray_count"])
	RenderingServer.environment_set_ssao_quality(p["ssao_quality"], p["ssao_half_size"],
		SSAO_ADAPTIVE_TARGET, SSAO_BLUR_PASSES, SSAO_FADEOUT_FROM, SSAO_FADEOUT_TO)
	RenderingServer.environment_set_ssr_roughness_quality(p["ssr_roughness_quality"])
	RenderingServer.environment_set_volumetric_fog_volume_size(p["volumetric_fog_size"], p["volumetric_fog_depth"])

## Reads back what the viewport holds (the RenderingServer globals have no getters).
## "" when it matches, otherwise the first mismatch.
static func verify(p: Dictionary, viewport: Viewport) -> String:
	for key in ["positional_shadow_atlas_size", "msaa_3d"]:
		if viewport.get(key) != p[key]:
			return "preset readback: %s is %s, want %s" % [key, viewport.get(key), p[key]]
	if not is_equal_approx(viewport.mesh_lod_threshold, float(p["mesh_lod_threshold"])):
		return "preset readback: mesh_lod_threshold is %s, want %s" % [viewport.mesh_lod_threshold, p["mesh_lod_threshold"]]
	return ""
