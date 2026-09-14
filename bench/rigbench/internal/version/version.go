// Package version carries the build identity stamped into every bundle manifest.
package version

import "runtime"

// Version is the rigbench release. Bundles record it (manifest.rigbench_version)
// so a metric can always be traced to the binary that produced it - the anchor
// for telling a real perf change from a tool change when numbers move between
// runs.
//
// This is the semver base. Commit is stamped over it at build time so two builds
// of the same base are still distinguishable (a base alone can't tell HEAD from
// a week-old checkout). Both are `var`, not `const`, so a release build can
// inject them with:
//
//	go build -ldflags "-X github.com/bunnystrike/rigbench/internal/version.Commit=$(git rev-parse --short HEAD)"
//
// An unstamped `go build`/`go test` leaves Commit empty and reports the bare
// base, which is honest: "some 0.1.0 dev build". See scripts/build.sh.
var (
	Version = "0.1.0"
	Commit  = ""
)

// Full is the version string recorded in bundles: the semver base plus the
// build commit when stamped ("0.1.0+ab12cd") or the bare base when not. This -
// not the bare base - is what belongs in provenance, so a corpus can tell two
// builds of the same release apart.
func Full() string {
	if Commit == "" {
		return Version
	}
	return Version + "+" + Commit
}

// String renders the full build identity for --version and manifests.
func String() string {
	return "rigbench " + Full() + " (" + runtime.GOOS + "/" + runtime.GOARCH + ")"
}
