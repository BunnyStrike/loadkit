package uiserver

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/plan"
	"github.com/bunnystrike/rigbench/internal/route"
)

// Device is one entry from the operator's device registry
// (~/.rigbench/devices.json). That file is deliberately OUTSIDE the repo -
// which machines you own is your setup, not part of the project - and bundles
// carry their own device_id, so nothing downstream depends on it. It is a
// convenience index, which is why a missing file is an empty list, not an error.
type Device struct {
	Alias      string `json:"alias"`
	Host       string `json:"host"`
	User       string `json:"user"`
	DeviceID   string `json:"device_id"`
	PlatformID string `json:"platform_id"`
	CPU        string `json:"cpu"`
	Board      string `json:"board"`
	OS         string `json:"os"`
	Session    string `json:"session"`
}

type deviceRegistry struct {
	Devices []Device `json:"devices"`
}

func (s *Server) handleDevices(w http.ResponseWriter, r *http.Request) {
	raw, err := os.ReadFile(s.cfg.DevicesPath)
	if os.IsNotExist(err) {
		writeJSON(w, http.StatusOK, []Device{})
		return
	}
	if err != nil {
		// Never "+err.Error()": DevicesPath is ALWAYS absolute (rigbench ui
		// resolves the default through os.UserHomeDir), so an *os.PathError
		// from ReadFile - "open /home/<operator>/.rigbench/devices.json:
		// permission denied" - hands an unauthenticated caller the operator's
		// username and home directory. See logAndRefuse for the full argument;
		// every 500 in this file and runs.go follows the same rule.
		logAndRefuse(w, "reading the device registry at "+s.cfg.DevicesPath, err,
			"cannot read the device registry; see the server log for detail")
		return
	}
	var reg deviceRegistry
	if err := json.Unmarshal(raw, &reg); err != nil {
		// A json syntax error carries an offset, not a path - but it does quote
		// bytes from the file, and this handler is not the right place to
		// reason about which of the registry's contents are safe to echo to an
		// unauthenticated caller. Log it, refuse cleanly.
		logAndRefuse(w, "parsing the device registry at "+s.cfg.DevicesPath, err,
			"the device registry is not valid JSON; see the server log for detail")
		return
	}
	if reg.Devices == nil {
		reg.Devices = []Device{}
	}
	writeJSON(w, http.StatusOK, reg.Devices)
}

// GameSummary is the subset of a recipe the UI needs to list and gate a game.
// It is deliberately NOT the whole recipe: the console must not become a second
// place where recipe semantics are interpreted.
type GameSummary struct {
	ID              string `json:"id"`
	AppID           string `json:"appid"`
	Kind            string `json:"kind"`
	RequiresSession string `json:"requires_session"`
	Passes          int    `json:"passes"`
}

func (s *Server) handleGames(w http.ResponseWriter, r *http.Request) {
	recipes, err := gamerecipe.Load(s.cfg.RecipeDir)
	if err != nil {
		// gamerecipe.Load names the offending file by its full path ("game
		// recipe /home/<operator>/rigbench/recipes/games/bad.yaml: no
		// platforms; it can never run"), so its text cannot be forwarded.
		logAndRefuse(w, "loading game recipes from "+s.cfg.RecipeDir, err,
			"cannot load the game recipes; one of them is unreadable or invalid - see the server log for which")
		return
	}
	out := make([]GameSummary, 0, len(recipes))
	for _, g := range recipes {
		// EffectiveKind resolves an empty Kind to gamerecipe.KindGameBenchmark
		// (the menu-nav default) so this package never invents its own name
		// for it - gamerecipe owns recipe-kind vocabulary, not the console.
		kind := g.EffectiveKind()
		req := g.RequiresSession
		if req == "" {
			req = "any"
		}
		out = append(out, GameSummary{
			ID: g.ID, AppID: g.AppID, Kind: kind,
			RequiresSession: req, Passes: g.Passes,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	writeJSON(w, http.StatusOK, out)
}

// PlanSummary names a plan file and the workloads it sweeps.
type PlanSummary struct {
	Name      string   `json:"name"`
	File      string   `json:"file"`
	Workloads []string `json:"workloads"`
}

func (s *Server) handlePlans(w http.ResponseWriter, r *http.Request) {
	out := []PlanSummary{}
	entries, err := os.ReadDir(s.cfg.PlanDir)
	if os.IsNotExist(err) {
		writeJSON(w, http.StatusOK, out)
		return
	}
	if err != nil {
		// os.ReadDir's error is an *os.PathError carrying PlanDir verbatim.
		logAndRefuse(w, "reading the plan directory "+s.cfg.PlanDir, err,
			"cannot read the plan directory; see the server log for detail")
		return
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".yaml") {
			continue
		}
		p, err := plan.Load(filepath.Join(s.cfg.PlanDir, e.Name()))
		if err != nil {
			// One malformed plan must not hide every other plan from the UI.
			continue
		}
		out = append(out, PlanSummary{Name: p.Name, File: e.Name(), Workloads: p.WorkloadIDs()})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].File < out[j].File })
	writeJSON(w, http.StatusOK, out)
}

// RouteSummary names a route and how many steps it drives.
type RouteSummary struct {
	Name  string `json:"name"`
	Steps int    `json:"steps"`
}

func (s *Server) handleRoutes(w http.ResponseWriter, r *http.Request) {
	routes, err := route.LoadDir(s.cfg.RouteDir)
	if err != nil {
		// route.LoadDir globs *.route.yaml and filepath.Glob does NOT error on
		// a missing directory (no matches, nil error) - a missing RouteDir has
		// already returned an empty map with a nil error before reaching this
		// branch. So a non-nil error here can only mean a *.route.yaml file
		// exists and failed to parse (missing name, no steps, unreadable).
		// That is a real, actionable problem and must surface as one: folding
		// it into "no routes configured" (200 []) would make a corrupt route
		// file indistinguishable from a clean machine with none authored yet -
		// the same absent-vs-broken distinction handleDevices/handleGames/
		// handlePlans all draw via os.IsNotExist.
		//
		// "Actionable" does not mean "verbatim": route.Load's own error names
		// the file by full path ("route /home/<operator>/rigbench/routes/
		// bad.route.yaml: missing name"), which is the operator's home
		// directory handed to an unauthenticated caller. The operator reads
		// WHICH file from the server log; the client is told only that one is
		// broken, which is all it can act on anyway.
		logAndRefuse(w, "loading routes from "+s.cfg.RouteDir, err,
			"cannot load the routes; one route file is unreadable or invalid - see the server log for which")
		return
	}
	out := make([]RouteSummary, 0, len(routes))
	for name, rt := range routes {
		out = append(out, RouteSummary{Name: name, Steps: len(rt.Steps)})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	writeJSON(w, http.StatusOK, out)
}
