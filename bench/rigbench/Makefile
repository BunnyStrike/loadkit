GO ?= go
LDFLAGS := -s -w

.PHONY: test test-go test-web build build-linux build-windows build-arm64 build-all schema-sync ui ui-reset clean

# test is BOTH halves of the codebase, not just the Go one.
#
# It used to be `go test ./...` alone. The console under internal/uiserver/web
# has its own vitest suite, and it was in no make target at all - so a change
# to a Go type whose zod mirror was not updated with it could pass every gate
# and still blank the Score screen in the browser. That is not hypothetical:
# three such defects (a zod rule the Go schema had already relaxed, a comment
# describing a refusal the schema no longer performs, and a field silently
# stripped on its way to the operator) all reached final review at once
# because nothing ever ran the suite that would have caught them.
test: test-go test-web

# CGO_ENABLED=0 here is not cosmetic symmetry with the build targets. It is the
# project's binding constraint (devices under test include SteamOS boxes with a
# read-only root, where nothing can be installed), so tests must exercise the
# same build mode the shipped binary uses - otherwise a dependency that quietly
# pulls in cgo passes the suite and fails only at link time. It also sidesteps a
# dyld "missing LC_UUID load command" crash seen running internal/schema tests
# under the toolchain's default CGO_ENABLED=1 on macOS.
test-go:
	CGO_ENABLED=0 $(GO) test ./...

# test-web type-checks the console and runs its vitest suite, including the
# Go<->zod parity check that reads the golden fixtures
# internal/uiserver/parity_test.go emits.
#
# The type check is `tsc --noEmit` rather than `pnpm run build`, which would
# also run vite and overwrite the committed dist/index.html placeholder - see
# the `ui` target. vitest transpiles without type-checking, so without this
# step a type error in the console would not fail any target at all.
#
# The pnpm probe is the same trade-off `ui` already makes: a machine with no
# Node must still be able to build and test rigbench (the committed
# dist/index.html placeholder exists for exactly that case), so an absent
# toolchain SKIPS with a message naming what was not run. It does not silently
# succeed and it does not fail the build.
#
# The probe is on the toolchain only. Once pnpm is present everything after it
# is fatal on failure - a dependency install that cannot complete, a type
# error, or a failing test all stop `make test`. Widening the skip to cover
# those would recreate the hole this target was added to close.
test-web:
	@if command -v pnpm >/dev/null 2>&1; then \
		cd internal/uiserver/web && pnpm install --ignore-workspace --frozen-lockfile --prefer-offline && pnpm exec tsc --noEmit && pnpm run test; \
	else \
		echo 'SKIPPING the console vitest suite: pnpm is not installed. The Go suite ran; internal/uiserver/web/src was NOT tested. Install pnpm (https://pnpm.io) to gate it here.' >&2; \
	fi

# schema-sync mirrors the canonical schema files (internal/schema/v1/, which
# go:embed reads) to the repo-root schema/v1/ that external consumers
# (couchrig, Games Revealed, loadkit) read. go:embed cannot reach outside its
# own package directory, so the canonical copy has to live under internal/ -
# this step is what keeps the two copies from drifting apart. Runs before
# every build target so a stale root copy can never ship.
schema-sync:
	mkdir -p schema/v1
	cp internal/schema/v1/manifest.schema.json schema/v1/manifest.schema.json
	cp internal/schema/v1/metrics.schema.json schema/v1/metrics.schema.json
	cp internal/schema/v1/profile.schema.json schema/v1/profile.schema.json
	cp internal/schema/v1/record.schema.json schema/v1/record.schema.json

build: schema-sync
	CGO_ENABLED=0 $(GO) build -ldflags '$(LDFLAGS)' -o dist/rigbench ./cmd/rigbench

build-linux: schema-sync
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 $(GO) build -ldflags '$(LDFLAGS)' -o dist/rigbench-linux-amd64 ./cmd/rigbench

build-windows: schema-sync
	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 $(GO) build -ldflags '$(LDFLAGS)' -o dist/rigbench-windows-amd64.exe ./cmd/rigbench

build-arm64: schema-sync
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 $(GO) build -ldflags '$(LDFLAGS)' -o dist/rigbench-linux-arm64 ./cmd/rigbench

build-all: build-linux build-windows build-arm64

# ui builds the console SPA into internal/uiserver/web/dist, which go:embed
# reads. It is deliberately NOT a dependency of `build`: a machine with no
# Node must still be able to build and test rigbench, so the placeholder
# dist/index.html is committed and this target overwrites it.
#
# That overwrite is exactly what git sees as a dirty file afterward - the
# same path is both the committed placeholder and vite's build output (see
# internal/uiserver/embed.go for the full arrangement). The reminder below
# exists so that dirty file doesn't get committed by an unrelated `git add -A`
# and quietly go stale for the next fresh clone.
# --ignore-workspace: this console is its own pnpm project with its own lockfile, but it now sits
# inside the rig monorepo, whose pnpm-workspace.yaml does not list it. Without the flag pnpm walks
# up to that workspace root, installs the monorepo instead, and the console's own dependencies
# never arrive (tsc then fails on @testing-library/user-event, and the build on everything else).
ui:
	cd internal/uiserver/web && pnpm install --ignore-workspace && pnpm run build
	@echo 'internal/uiserver/web/dist/index.html is now the BUILT page and will show as modified in git. That is expected - do NOT commit it; run "make ui-reset" to restore the committed placeholder.' >&2

# ui-reset restores web/dist/index.html to the committed Node-free placeholder
# that a fresh clone with no Node compiles against (go:embed fails at compile
# time if the file is missing entirely). Run this after `make ui` once you are
# done exercising the real build locally, so the working tree goes back to
# matching what is meant to be committed.
ui-reset:
	git checkout -- internal/uiserver/web/dist/index.html

clean:
	rm -rf dist
