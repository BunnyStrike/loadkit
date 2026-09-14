// Package steamenv reads the facts Steam itself leaves on disk about an
// installed game: the appmanifest build id and the Proton build that last
// prepared its compatdata prefix. Both used to be typed by the operator
// (`--build-id`, `push --proton`); a typed value is a claim, a file Steam wrote
// is evidence, and the video pipeline's "zero manual fields" rule needs the
// latter.
//
// Every function takes an fs.FS root plus a root-relative steamapps path so
// it is testable against fixtures and honest about where it looked. A missing
// source is ErrNotFound - never "", never a placeholder.
package steamenv

import (
	"errors"
	"fmt"
	"io/fs"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// ErrNotFound: the file that would carry the fact does not exist or is empty.
var ErrNotFound = errors.New("steamenv: not found")

// DefaultSteamapps is the stock Steam client library on Linux.
func DefaultSteamapps(home string) string {
	return filepath.Join(home, ".local", "share", "Steam", "steamapps")
}

// RootRel turns an absolute path into the fs.FS-relative form os.DirFS("/")
// expects. A relative path is returned unchanged.
func RootRel(p string) string {
	p = filepath.ToSlash(p)
	return strings.TrimPrefix(p, "/")
}

var buildIDRe = regexp.MustCompile(`"buildid"\s+"(\d+)"`)

// BuildID returns the appmanifest "buildid" for appid, searching the given
// steamapps dir first and then every library folder listed in its
// libraryfolders.vdf (a game on an SD card or second disk has its manifest in
// THAT library's steamapps, not the default one).
func BuildID(root fs.FS, steamapps, appid string) (string, error) {
	for _, dir := range libraries(root, steamapps) {
		b, err := fs.ReadFile(root, path.Join(dir, "appmanifest_"+appid+".acf"))
		if err != nil {
			continue
		}
		if m := buildIDRe.FindSubmatch(b); m != nil {
			return string(m[1]), nil
		}
	}
	return "", fmt.Errorf("%w: appmanifest_%s.acf with a buildid in %s or its library folders", ErrNotFound, appid, steamapps)
}

// ProtonVersion returns the Proton build named in compatdata/<appid>/version,
// which the proton script rewrites every time it prepares the prefix. The
// file's format is "<unix-timestamp> <name>" (the tool's own version file,
// copied), e.g. "1719954646 proton-9.0-4"; a single-token file is taken as
// the name itself. NOTE (2026-09-05): this format is from reading the proton
// script, not yet from a cat on the box - see the design doc's open items.
func ProtonVersion(root fs.FS, steamapps, appid string) (string, error) {
	for _, dir := range libraries(root, steamapps) {
		b, err := fs.ReadFile(root, path.Join(dir, "compatdata", appid, "version"))
		if err != nil {
			continue
		}
		line := strings.TrimSpace(strings.SplitN(string(b), "\n", 2)[0])
		fields := strings.Fields(line)
		switch {
		case len(fields) == 0:
			return "", fmt.Errorf("%w: compatdata/%s/version is empty", ErrNotFound, appid)
		case len(fields) == 1:
			return fields[0], nil
		default:
			if _, err := strconv.ParseInt(fields[0], 10, 64); err == nil {
				return fields[len(fields)-1], nil
			}
			return line, nil
		}
	}
	return "", fmt.Errorf("%w: compatdata/%s/version in %s or its library folders", ErrNotFound, appid, steamapps)
}

// libraries lists steamapps directories to search: the given one, then each
// libraryfolders.vdf path's steamapps (deduplicated, order preserved).
func libraries(root fs.FS, steamapps string) []string {
	out := []string{steamapps}
	seen := map[string]bool{steamapps: true}
	if b, err := fs.ReadFile(root, path.Join(steamapps, "libraryfolders.vdf")); err == nil {
		for _, p := range parseLibraryFolderPaths(string(b)) {
			dir := path.Join(RootRel(p), "steamapps")
			if !seen[dir] {
				seen[dir] = true
				out = append(out, dir)
			}
		}
	}
	return out
}

var libraryPathRe = regexp.MustCompile(`"path"\s+"([^"]+)"`)

// parseLibraryFolderPaths pulls every "path" value out of libraryfolders.vdf.
// Steam's VDF is a simple quoted key/value tree; a regex on the one key we
// need is enough and avoids a VDF parser dependency.
func parseLibraryFolderPaths(vdf string) []string {
	var out []string
	for _, m := range libraryPathRe.FindAllStringSubmatch(vdf, -1) {
		// Steam escapes backslashes on Windows ("C:\\Games"); unescape so the
		// path joins cleanly.
		out = append(out, strings.ReplaceAll(m[1], `\\`, `\`))
	}
	return out
}
