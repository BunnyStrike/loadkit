package uiserver

import (
	"embed"
	"io/fs"
	"net/http"
	"strings"
)

// The built SPA is embedded so `rigbench ui` is a single binary with no
// runtime asset path to get wrong.
//
// Two constraints shape this, and both are load-bearing:
//
//  1. go:embed CANNOT reach outside its own package directory - the same
//     constraint recorded in internal/schema/schema.go, which is why the
//     canonical schema files live under internal/ rather than at repo root.
//     So the frontend lives at internal/uiserver/web/, not ./web/.
//  2. go:embed fails at COMPILE time if the directory is missing. A fresh
//     clone on a machine with no Node must still build and test, so
//     web/dist/index.html is committed as a placeholder and `make ui`
//     overwrites it with the real build. Never gitignore that file.
//
// That second point means web/dist/index.html plays TWO roles that trade off
// against each other, and it is worth writing the whole arrangement down in
// one place rather than making the next person hitting a dirty file
// reconstruct it:
//
//   - It is the committed placeholder ("rigbench console assets have not
//     been built. Run `make ui`.") that a Node-free clone compiles against.
//   - It is also exactly where `make ui` (vite) writes its real build output.
//
// The consequence: a plain `make build`, with no `make ui` first, embeds the
// placeholder - so the resulting binary serves the "run make ui" page. That
// is INTENDED, not a bug: it is what keeps the Node-free build path honest
// (see the CGO_ENABLED=0 comment in the Makefile for the sibling constraint
// this mirrors). `make ui && make build` embeds the real SPA instead.
//
// Because both roles share one path, running `make ui` leaves this file
// modified in git - that is `make ui` doing its job, not a mistake to
// silently paper over. The built file must never be the one that is
// committed; run `make ui-reset` (git checkout of this file) to put the
// placeholder back before committing.
//
//go:embed all:web/dist
var webFS embed.FS

// staticHandler serves the built SPA, falling back to index.html for unknown
// paths so client-side routing survives a refresh or a deep link. It is
// mounted at "/" only - /api/ is matched by more specific patterns and never
// reaches here, which matters because an API path that fell through would
// return HTML that a client would try to parse as JSON.
func staticHandler() http.Handler {
	sub, err := fs.Sub(webFS, "web/dist")
	if err != nil {
		// Only reachable if the embed directive and this path disagree,
		// which is a build-time mistake, not a runtime condition.
		panic("uiserver: embedded web/dist missing: " + err.Error())
	}
	files := http.FileServer(http.FS(sub))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// CRITICAL: "GET /" is a CATCH-ALL in Go's ServeMux. A registered
		// pattern like "GET /api/runs" is more specific and wins, but an
		// UNREGISTERED path under /api/ (a typo, or a client built against a
		// newer version) has no more specific pattern - so without this guard
		// it would fall through here and be answered with the SPA shell. A
		// client would then parse HTML as JSON and report a confusing schema
		// error instead of a plain 404.
		if strings.HasPrefix(r.URL.Path, "/api/") {
			writeError(w, http.StatusNotFound, "no such endpoint: "+r.URL.Path)
			return
		}

		if _, err := fs.Stat(sub, strings.TrimPrefix(r.URL.Path, "/")); err == nil && r.URL.Path != "/" {
			files.ServeHTTP(w, r)
			return
		}
		// Unknown non-API path: serve the shell so the SPA's client-side
		// router can handle it, which is what makes a deep link survive a
		// browser refresh.
		r2 := r.Clone(r.Context())
		r2.URL.Path = "/"
		files.ServeHTTP(w, r2)
	})
}
