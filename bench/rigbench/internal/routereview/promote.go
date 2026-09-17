package routereview

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// rewriteProvenanceHeader replaces the leading provenance comment block
// (all lines starting with '#' at the very top of the file) with a single
// reviewed-marker comment line, leaving the name:/steps: body unchanged.
func rewriteProvenanceHeader(routeYAML, reviewer, now string) string {
	lines := strings.Split(routeYAML, "\n")

	// Find the end of the leading comment block.
	i := 0
	for i < len(lines) && strings.HasPrefix(strings.TrimSpace(lines[i]), "#") {
		i++
	}

	// Build the new marker line.
	marker := fmt.Sprintf("# AI-DISCOVERED route, REVIEWED + approved by %s on %s. Cleared to run; seals as capture_source=imported.", reviewer, now)

	// Reconstruct: marker + remaining body lines (skip the i-th empty line if present).
	result := []string{marker}
	result = append(result, lines[i:]...)
	return strings.Join(result, "\n")
}

// copyFileBytes copies a file from src to dst, creating dst if needed.
func copyFileBytes(src, dst string) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if err := os.WriteFile(dst, data, 0o644); err != nil {
		return err
	}
	return nil
}

// Promote copies a reviewed candidate into the real routes/ and recipes/games/
// directories and flips its status to "approved".
func Promote(c Candidate, routesDir, recipesDir, reviewer, now string) (routePath, recipePath string, err error) {
	// Read the candidate's route file.
	routeFilePath := filepath.Join(c.Dir, c.Game+"-fixed.route.yaml")
	routeData, err := os.ReadFile(routeFilePath)
	if err != nil {
		return "", "", fmt.Errorf("read route file: %w", err)
	}

	// Rewrite the provenance header.
	routeYAML := rewriteProvenanceHeader(string(routeData), reviewer, now)

	// Create routes directory.
	if err := os.MkdirAll(routesDir, 0o755); err != nil {
		return "", "", fmt.Errorf("mkdir routesDir: %w", err)
	}

	// Write the rewritten route.
	routePath = filepath.Join(routesDir, c.Route.Name+".route.yaml")
	if err := os.WriteFile(routePath, []byte(routeYAML), 0o644); err != nil {
		return "", "", fmt.Errorf("write route: %w", err)
	}

	// Create recipes directory.
	if err := os.MkdirAll(recipesDir, 0o755); err != nil {
		return "", "", fmt.Errorf("mkdir recipesDir: %w", err)
	}

	// Copy the recipe file.
	recipeFilePath := filepath.Join(c.Dir, c.Game+".yaml")
	recipePath = filepath.Join(recipesDir, c.Game+".yaml")
	if err := copyFileBytes(recipeFilePath, recipePath); err != nil {
		return "", "", fmt.Errorf("copy recipe: %w", err)
	}

	// Collect all unique checkpoint references and copy them.
	referenced := make(map[string]bool)
	for _, platform := range c.Recipe.Platforms {
		for _, checkpoint := range platform.Checkpoints {
			ref := checkpoint.Reference
			if ref != "" && !referenced[ref] {
				referenced[ref] = true
				srcPath := filepath.Join(c.Dir, ref)
				dstPath := filepath.Join(recipesDir, ref)
				// Check if source file exists.
				if _, err := os.Stat(srcPath); err != nil {
					return "", "", fmt.Errorf("checkpoint reference file missing: %s", ref)
				}
				if err := copyFileBytes(srcPath, dstPath); err != nil {
					return "", "", fmt.Errorf("copy checkpoint reference %s: %w", ref, err)
				}
			}
		}
	}

	// Write candidate.status = "approved\n".
	statusPath := filepath.Join(c.Dir, "candidate.status")
	if err := os.WriteFile(statusPath, []byte("approved\n"), 0o644); err != nil {
		return "", "", fmt.Errorf("write candidate.status: %w", err)
	}

	return routePath, recipePath, nil
}
