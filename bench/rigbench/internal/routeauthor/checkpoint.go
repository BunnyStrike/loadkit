// Package routeauthor turns an accepted scene-candidate + nav transcript into a
// reviewable fixed-route candidate: a determinism checkpoint, a distilled route,
// a reproducibility verdict, and the emitted candidate artifacts. It is pure
// (file I/O + data transforms); it never launches a game, seals a bundle, or
// publishes — the human review gate (slice 5) owns promotion.
package routeauthor

import (
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"os"
	"path/filepath"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/screendetect"
)

// AuthorCheckpoint copies the vantage screenshot into destDir as the checkpoint
// reference and builds a gamerecipe.Checkpoint. No cropping: screendetect.Match
// crops Region from the full-frame reference and the shot at run time.
func AuthorCheckpoint(shotPath, destDir, name string, region [4]float64, threshold float64) (gamerecipe.Checkpoint, error) {
	var cp gamerecipe.Checkpoint
	if !(0 <= region[0] && region[0] < region[2] && region[2] <= 1 &&
		0 <= region[1] && region[1] < region[3] && region[3] <= 1) {
		return cp, fmt.Errorf("routeauthor: region %v out of [0,1] with x0<x2,y0<y2", region)
	}
	f, err := os.Open(shotPath)
	if err != nil {
		return cp, err
	}
	defer f.Close()
	dc, _, err := image.DecodeConfig(f)
	if err != nil {
		return cp, fmt.Errorf("routeauthor: decode %s: %w", shotPath, err)
	}
	if err := copyFile(shotPath, filepath.Join(destDir, name+".png")); err != nil {
		return cp, err
	}
	return gamerecipe.Checkpoint{
		Name:        name,
		Reference:   name + ".png",
		Region:      region,
		Threshold:   threshold,
		Aspect:      aspectRatioString(dc.Width, dc.Height),
		NormalizeTo: screendetect.NormalizeToFrame,
	}, nil
}

func aspectRatioString(w, h int) string {
	if h == 0 {
		return ""
	}
	g := gcd(w, h)
	return fmt.Sprintf("%d:%d", w/g, h/g)
}

func gcd(a, b int) int {
	for b != 0 {
		a, b = b, a%b
	}
	if a < 0 {
		return -a
	}
	if a == 0 {
		return 1
	}
	return a
}

func copyFile(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	if _, err := io.Copy(out, in); err != nil {
		return err
	}
	return out.Close()
}
