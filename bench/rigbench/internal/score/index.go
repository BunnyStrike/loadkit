package score

// ModelVersion identifies the scoring model. Scores from different model
// versions are NEVER comparable (spec §B3).
//
// v0 is deliberately equal-weight: spec §I defers real weights until P0 has
// produced enough data to set them on evidence. v1 freezes in P1.
const ModelVersion = "rigindex@v0"

// RigIndex folds the axes into one composite, baseline device = 100.
// Axes with no data (0) are excluded rather than dragging the score down.
func RigIndex(ax Axes) (float64, string) {
	var present []float64
	for _, v := range []float64{ax.Raster, ax.Pacing, ax.Efficiency} {
		if v > 0 {
			present = append(present, v)
		}
	}
	return geomean(present), ModelVersion
}
