package routereview

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// safeRel joins name onto base, rejecting absolute paths and any name that
// escapes base via "..". Reference/Name/Game come from AI-authored candidate
// data and must never resolve outside the intended target directory.
func safeRel(base, name string) (string, error) {
	if name == "" {
		return "", fmt.Errorf("empty path element")
	}
	if filepath.IsAbs(name) {
		return "", fmt.Errorf("path must be relative, got absolute: %q", name)
	}
	joined := filepath.Join(base, name)
	rel, err := filepath.Rel(base, joined)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("path escapes target directory: %q", name)
	}
	return joined, nil
}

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

	// Reconstruct: marker + all remaining body lines starting at index i (the
	// first line that is not part of the leading comment block).
	result := []string{marker}
	result = append(result, lines[i:]...)
	return strings.Join(result, "\n")
}

// rewriteRecipeProvenance replaces the "NOT reviewed." marker that
// internal/routeauthor/emit.go writes into the recipe YAML's notes: block
// with a REVIEWED + approved-by marker, so a promoted recipe never claims to
// be unreviewed. The rest of the notes — including the numbered
// "AI-DISCOVERED — verify:" operator checklist — is left intact, since that
// checklist stays useful after promotion. There is exactly one occurrence of
// the literal substring in an emitted candidate recipe.
func rewriteRecipeProvenance(recipeYAML, reviewer, now string) string {
	marker := fmt.Sprintf("REVIEWED + approved by %s on %s.", reviewer, now)
	return strings.Replace(recipeYAML, "NOT reviewed.", marker, 1)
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
	// Validate and read the candidate's route file.
	routeFileName, err := safeRel(c.Dir, c.Game+"-fixed.route.yaml")
	if err != nil {
		return "", "", fmt.Errorf("validate route filename: %w", err)
	}
	routeData, err := os.ReadFile(routeFileName)
	if err != nil {
		return "", "", fmt.Errorf("read route file: %w", err)
	}

	// Rewrite the provenance header.
	routeYAML := rewriteProvenanceHeader(string(routeData), reviewer, now)

	// Validate and read the candidate's recipe file.
	recipeFileName, err := safeRel(c.Dir, c.Game+".yaml")
	if err != nil {
		return "", "", fmt.Errorf("validate recipe source: %w", err)
	}
	recipeData, err := os.ReadFile(recipeFileName)
	if err != nil {
		return "", "", fmt.Errorf("read recipe file: %w", err)
	}

	// Rewrite the recipe's provenance notes so a promoted recipe never claims
	// to be unreviewed.
	recipeYAML := rewriteRecipeProvenance(string(recipeData), reviewer, now)

	// Resolve destination paths. safeRel does no filesystem access, so this
	// is safe to do before either destination directory exists.
	routeNameFile, err := safeRel(routesDir, c.Route.Name+".route.yaml")
	if err != nil {
		return "", "", fmt.Errorf("validate route destination: %w", err)
	}
	recipeDstName, err := safeRel(recipesDir, c.Game+".yaml")
	if err != nil {
		return "", "", fmt.Errorf("validate recipe destination: %w", err)
	}

	// Overwrite guard: never clobber a pre-existing artifact — e.g. a
	// hand-authored TRUSTED route/recipe that happens to share this
	// candidate's name/id — with no warning. Check both destinations before
	// writing anything, so a collision leaves the whole promote a no-op.
	if _, statErr := os.Stat(routeNameFile); statErr == nil {
		return "", "", fmt.Errorf("promote: destination route already exists: %s (remove/rename it, or choose a different --routes-dir)", routeNameFile)
	}
	if _, statErr := os.Stat(recipeDstName); statErr == nil {
		return "", "", fmt.Errorf("promote: destination recipe already exists: %s (remove/rename it, or choose a different --recipes-dir)", recipeDstName)
	}

	// Create routes directory.
	if err := os.MkdirAll(routesDir, 0o755); err != nil {
		return "", "", fmt.Errorf("mkdir routesDir: %w", err)
	}

	// Write the rewritten route.
	routePath = routeNameFile
	if err := os.WriteFile(routePath, []byte(routeYAML), 0o644); err != nil {
		return "", "", fmt.Errorf("write route: %w", err)
	}

	// Create recipes directory.
	if err := os.MkdirAll(recipesDir, 0o755); err != nil {
		return "", "", fmt.Errorf("mkdir recipesDir: %w", err)
	}

	// Write the rewritten recipe.
	recipePath = recipeDstName
	if err := os.WriteFile(recipePath, []byte(recipeYAML), 0o644); err != nil {
		return "", "", fmt.Errorf("write recipe: %w", err)
	}

	// Collect all unique checkpoint references and copy them.
	referenced := make(map[string]bool)
	for _, platform := range c.Recipe.Platforms {
		for _, checkpoint := range platform.Checkpoints {
			ref := checkpoint.Reference
			if ref != "" && !referenced[ref] {
				referenced[ref] = true
				// Validate reference path for read from candidate dir.
				srcPath, err := safeRel(c.Dir, ref)
				if err != nil {
					return "", "", fmt.Errorf("validate checkpoint reference read path: %w", err)
				}
				// Validate reference path for write to recipes dir.
				dstPath, err := safeRel(recipesDir, ref)
				if err != nil {
					return "", "", fmt.Errorf("validate checkpoint reference write path: %w", err)
				}
				// Copy the reference file; wraps the error if file is missing.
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
