// Package gamerecipe models a benchmark-mode game as DATA: how to launch it, set
// its settings, reach + trigger its benchmark, collect its result, and quit —
// with per-platform sections because the launch command is uniform (steam://)
// but config paths, routes and quit differ per OS/session.
package gamerecipe

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"
)

// KindStandalone is a game whose benchmark runs with no in-game navigation:
// write a trigger/settings file, launch, it auto-benchmarks and exits. The
// default (empty Kind) is the menu-nav path.
const KindStandalone = "standalone_benchmark"

// KindFixedRoute is a game with NO built-in benchmark, benched over a
// deterministic scripted route from a rigbench-curated save while MangoHud logs.
// See internal/gamerun/fixedroute.go and the fixed-route design spec.
const KindFixedRoute = "fixed_route"

// KindGameBenchmark names the menu-nav path: launcher + route + in-game
// benchmark, navigated via synthetic input rather than a trigger file or a
// scripted fixed route. It is the default when Kind is left empty in a
// recipe's YAML - this constant exists so callers outside this package (e.g.
// internal/uiserver, which must report a recipe's effective kind to a UI
// without inventing its own vocabulary for it) never have to hardcode the
// string "game_benchmark" or guess at what an empty Kind means.
const KindGameBenchmark = "game_benchmark"

// Launcher describes an intermediate launcher to clear before the game (e.g.
// REDlauncher). Clear is an input token that dismisses it (verified: btn:a
// clicks REDlauncher's Play via Steam Input). Empty = no launcher.
type Launcher struct {
	Name  string `yaml:"name"`
	Clear string `yaml:"clear"`
	// NeedsDesktop marks a launcher that only works in SteamOS desktop mode,
	// not game mode (gamescope) - some launchers render nothing or refuse
	// input under gamescope. Executor.Execute warns loudly (not fatally) when
	// this is true and the live session is game mode; it does not attempt to
	// switch modes (future work).
	NeedsDesktop bool `yaml:"needs_desktop"`
	// Process is the launcher's OS process name (e.g. "REDprelauncher"), used to
	// kill a stale launcher before relaunching so instances don't pile up across
	// passes when a clear misses. Optional.
	Process string `yaml:"process"`
	// Detect, when set, lets the runner visually confirm the launcher is on
	// screen so it sends Clear only WHILE the launcher is up, retrying across
	// the launcher's load window (robust to Play not being focused the instant
	// of the first press) and stopping the moment it disappears. Without it the
	// runner falls back to a fixed wait then a single blind Clear.
	Detect *LauncherDetect `yaml:"detect"`
}

// LauncherDetect is the visual signature of the launcher screen (a fractional
// region compared to a committed reference crop). Mirrors screendetect.Signature
// as pure data; the command resolves Reference against the recipe dir and builds
// the screendetect.Signature the runner uses.
type LauncherDetect struct {
	Reference string     `yaml:"reference"`
	Region    [4]float64 `yaml:"region"`
	Threshold float64    `yaml:"threshold"`
}

// Modal is a blocking dialog the executor must auto-dismiss to run unattended
// (e.g. Cyberpunk's CONTROLLER DISCONNECTED). Reference is a screenshot showing
// the modal, resolved relative to the recipe directory by the command building
// the run. Region is fractional (0..1). Threshold is the max normalized
// mean-abs-diff that still counts as present. Dismiss is the input step that
// clears it (e.g. btn:a). A route's dismiss:<Name> step selects this by Name.
//
// NormalizeTo mirrors screendetect.Signature.NormalizeTo: "frame" (default,
// when empty) or "content". LEAVE THIS EMPTY for a modal, always. This is
// NOT because a Modal's own subject is a dialog — the hazard "content"
// carries is SHOT-dependent, not subject-dependent: it can be tripped by
// ANY shot containing a centered bright region on a dark backdrop (a
// transient overlay, a fade, a dark scene), regardless of what the
// signature itself is looking for, and no choice of subject makes that safe
// to rule out. A Modal exists specifically to detect dialogs/overlays, so
// its own shots are disproportionately likely to contain exactly this
// shape at the moment it matters most. See screendetect.Signature.NormalizeTo
// for the full explanation and a measured false-positive before ever
// considering "content" here.
type Modal struct {
	Name        string     `yaml:"name"`
	Reference   string     `yaml:"reference"`
	Region      [4]float64 `yaml:"region"`
	Threshold   float64    `yaml:"threshold"`
	Dismiss     string     `yaml:"dismiss"`
	NormalizeTo string     `yaml:"normalize_to"`
}

// Checkpoint is a navigation waypoint a route asserts with expect:<Name>. It
// mirrors screendetect.Signature as pure data, like Modal, but has NO dismiss
// step: a checkpoint is a question ("are we where we think we are?"), not an
// obstacle. Aspect is the display aspect ratio the Reference was captured at
// ("16:9"); a shot at a different aspect makes the signature unusable and fails
// the route rather than comparing misaligned crops.
//
// NormalizeTo mirrors screendetect.Signature.NormalizeTo: "frame" (default,
// when empty — Region is fractional of the raw screenshot, today's original
// behavior) or "content" (Region is fractional of the detected rendered
// content box, surviving different scaling chains across machines). The
// hazard "content" carries is SHOT-dependent, not subject-dependent: it is
// not enough that this checkpoint's own subject is genuine, non-dialog game
// content — any SHOT it is ever matched against that happens to contain a
// centered bright region on an otherwise dark frame (a transient overlay, a
// fade-to-black transition, a dark scene) is indistinguishable from a
// pillarboxed render and can be silently normalized against THAT region
// instead of the frame. Only set "content" where every shot this checkpoint
// will ever run against — for its entire capture window, not just the
// reference — is guaranteed free of such dark-backdrop overlays and fades,
// and set Threshold defensively: a mis-normalized shot can score a perfect
// 0.0000, not just "somewhat present". See screendetect.Signature.NormalizeTo
// for the full explanation and a measured false-positive.
//
// AUTHORING RULE: a checkpoint whose Threshold is too loose matches everything
// and is silently a no-op — reintroducing the exact bug expect: exists to
// remove, while looking fixed. Every committed checkpoint must ship with at
// least one positive and two NEGATIVE fixtures drawn from screens the route
// actually passes through, with the scores recorded.
type Checkpoint struct {
	Name        string     `yaml:"name"`
	Reference   string     `yaml:"reference"`
	Region      [4]float64 `yaml:"region"`
	Threshold   float64    `yaml:"threshold"`
	Aspect      string     `yaml:"aspect"`
	NormalizeTo string     `yaml:"normalize_to"`
}

// Platform is the per-OS/session detail. Paths may contain {prefix} / {userprofile}.
type Platform struct {
	SettingsFile string `yaml:"settings_file"`
	ResultDir    string `yaml:"result_dir"`
	Route        string `yaml:"route"`      // route name (Task 1) to reach + run the benchmark
	QuitRoute    string `yaml:"quit_route"` // optional; executor prefers steam://close
	// Modals are blocking dialogs to auto-dismiss during navigation; a route
	// step dismiss:<Modal.Name> triggers detection. Optional — empty means the
	// platform declares none and behaves as before.
	Modals []Modal `yaml:"modals"`
	// Checkpoints are navigation waypoints asserted by a route's expect:<name>
	// step. Optional — empty means the route declares no checkpoints.
	Checkpoints []Checkpoint `yaml:"checkpoints"`
	// Standalone-benchmark fields (Kind == KindStandalone). InstallDir is the
	// game's install directory (may contain {steamapps}); TriggerFile is written
	// into it to arm the benchmark; TemplateFile is the base settings file the
	// trigger is derived from; ResultGlob matches the game's output file(s) in
	// InstallDir. Unused by game_benchmark recipes.
	InstallDir   string `yaml:"install_dir"`
	TriggerFile  string `yaml:"trigger_file"`
	TemplateFile string `yaml:"template_file"`
	ResultGlob   string `yaml:"result_glob"`
	// ProcessName is the game's OS process (substring) used to detect it is
	// running/gone (e.g. "AI.exe"). Required for standalone_benchmark recipes,
	// whose completion gate depends on the process exiting; menu-nav recipes use
	// the --exe flag instead.
	ProcessName string `yaml:"process_name"`
	// ExecPath, when set, makes a standalone_benchmark run start this native
	// binary directly instead of launching through Steam (superbench, spec
	// 2026-09-22 §7.1). May contain {home}. AppID is not required when set.
	ExecPath string `yaml:"exec_path"`
	// Fixed-route fields (Kind == KindFixedRoute). SaveParent is the directory
	// that CONTAINS the game's per-account save folder (may contain {prefix});
	// the runner resolves the account (STEAMID64) subdir under it at run time.
	// CuratedSave is the rigbench-curated benchmark save DIRECTORY, relative to
	// the game-recipe directory (e.g. "cache/spider-man-remastered-benchmark"),
	// installed non-destructively over SaveParent's account subdir for the run.
	// Unused by other kinds.
	SaveParent  string `yaml:"save_parent"`
	CuratedSave string `yaml:"curated_save"`
	// SaveDirDirect selects how the swapped save directory is resolved under
	// SaveParent. false (default): SaveParent CONTAINS a per-account STEAMID64
	// subdir that is the real save dir (e.g. Spider-Man's Documents/<game>/<id>/).
	// true: SaveParent IS the save dir to swap (no account subdir — e.g.
	// Starfield's Documents/My Games/Starfield/Saves/). Verified per game.
	SaveDirDirect bool `yaml:"save_dir_direct"`
	// RunMode records HOW the game runs on this OS: "native" (a native binary
	// for this OS) or "proton" (a Windows build via Proton, on Linux/SteamOS).
	// Documentation for the cross-OS suite + a reminder that ProcessName must
	// match the mode (e.g. "portal2_linux" native vs "portal2.exe" under Proton).
	// Optional; empty = unspecified.
	RunMode string `yaml:"run_mode"`
}

// GameRecipe is one benchmark-mode game.
type GameRecipe struct {
	ID           string              `yaml:"id"`
	AppID        string              `yaml:"appid"`
	ResultFormat string              `yaml:"result_format"` // which import --format reads the output
	Passes       int                 `yaml:"passes"`
	Launcher     Launcher            `yaml:"launcher"`
	Platforms    map[string]Platform `yaml:"platforms"`
	// RouteGameVersion is the game version the recipe's route (Platform.Route)
	// was authored/verified against, e.g. "2.31" - read from the benchmark's
	// own summary.json at Execute time and compared against this to warn when
	// a patch may have moved menus and silently broken navigation. Empty
	// means the recipe has not declared one yet; Execute skips the check
	// silently in that case.
	RouteGameVersion string `yaml:"route_game_version"`
	// SettingsMap maps a ladder-rung field (e.g. "ray_tracing") to the game's
	// own config setting name (e.g. "RayTracing"). Every game names them
	// differently; this is the per-game translation (Task 3 consumes it).
	SettingsMap map[string]string `yaml:"settings_map"`
	// Limiters declares how to lift the game's OWN frame limiters for an uncapped run
	// (gamerun --uncap). GameSettings are trigger-file keys and their uncapped values, written
	// on top of the template. The DXVK present-interval override needs no entry here: it
	// follows from a platform's run_mode "proton". See internal/limiters.
	Limiters Limiters `yaml:"limiters"`
	// Kind selects the executor path. Empty = the menu-nav "game_benchmark"
	// (launcher + route + in-game benchmark). "standalone_benchmark" = the
	// trigger-file path (see KindStandalone).
	Kind string `yaml:"kind"`
	// LaunchArgs are extra arguments passed at launch (via steam -applaunch)
	// for standalone_benchmark games whose benchmark is triggered by a flag,
	// e.g. ["-benchmark", "-engine_settings=BENCHMARK.TXT"] for Alien: Isolation.
	// Empty = launch with no extra args.
	LaunchArgs []string `yaml:"launch_args"`
	// RequiresSession declares the SteamOS session mode this recipe's benchmark
	// needs: "game" (gamescope game mode), "desktop" (a real windowing desktop:
	// desktop/wayland/x11), or "" / "any" (no requirement). The gamerun command
	// refuses to launch when the live session cannot satisfy it, turning a
	// wrong-mode crash (e.g. Metro's WinForms launcher under gamescope) into an
	// up-front, actionable error. Session is already a platform-id discriminator,
	// so bundles from different modes never average together.
	RequiresSession string `yaml:"requires_session"`
	// ExpectedBuild is the build id the device under test should be running
	// (superbench: the exported git short sha). A result that self-reports a
	// different build WARNS and is recorded in the bundle notes; it never fails.
	ExpectedBuild string `yaml:"expected_build"`
	// ValidatedBuilds lists build ids that passed hardware validation (spec
	// §8.4). `rigbench push` refuses a superbench bundle whose build is not here.
	ValidatedBuilds []string `yaml:"validated_builds"`
	// Notes is free-text operator guidance surfaced in docs/handoff (e.g. "demo
	// recording needs a desktop session; playback runs anywhere"). Not consumed
	// by the runner.
	Notes string `yaml:"notes"`
}

// Limiters is a recipe's frame-limiter declaration (GameRecipe.Limiters).
type Limiters struct {
	GameSettings map[string]string `yaml:"game_settings"`
}

// PlatformFor returns the platform section for a GOOS. goos MUST be
// runtime.GOOS ("linux"/"windows"/"darwin") — the same key the Platforms map is
// keyed on — NOT platform.Info.OS (the distro string, e.g. "SteamOS", used for
// attribution; a different thing entirely). Passing platform.Info.OS here will
// make every game report "not runnable here". session is currently unused —
// accepted and reserved for future game-mode/desktop-specific sections; today
// only the OS key is used, and a missing section means "not runnable here"
// (recorded, not an error) — e.g. Mac, where most Windows AAA do not run.
func (g GameRecipe) PlatformFor(goos, session string) (Platform, bool) {
	p, ok := g.Platforms[goos]
	return p, ok
}

// IsStandalone reports whether this recipe uses the standalone_benchmark path.
func (g GameRecipe) IsStandalone() bool { return g.Kind == KindStandalone }

// IsFixedRoute reports whether this recipe uses the fixed_route path.
func (g GameRecipe) IsFixedRoute() bool { return g.Kind == KindFixedRoute }

// EffectiveKind returns the recipe's dispatch kind, resolving the empty-Kind
// default to KindGameBenchmark. Callers that need to DISPLAY or REPORT a
// recipe's kind (rather than switch on it internally, where comparing against
// "" is fine) should use this instead of reading Kind directly, so the
// menu-nav default has exactly one name across the codebase.
func (g GameRecipe) EffectiveKind() string {
	if g.Kind == "" {
		return KindGameBenchmark
	}
	return g.Kind
}

// BuildValidated reports whether id is listed in ValidatedBuilds.
func (g GameRecipe) BuildValidated(id string) bool {
	return id != "" && slices.Contains(g.ValidatedBuilds, id)
}

// Load reads every *.yaml in dir.
func Load(dir string) (map[string]GameRecipe, error) {
	paths, err := filepath.Glob(filepath.Join(dir, "*.yaml"))
	if err != nil {
		return nil, err
	}
	out := map[string]GameRecipe{}
	for _, p := range paths {
		// A candidate dir (internal/routeauthor.EmitCandidate) colocates a
		// *-fixed.route.yaml beside the recipe *.yaml it wires to, so the
		// *.yaml glob above also matches route files there; skip them
		// explicitly rather than misparsing them as a (non-)recipe. Real
		// recipe files never use this suffix — route.LoadDir already reads
		// *.route.yaml as the route package's own, disjoint naming
		// convention.
		if strings.HasSuffix(p, ".route.yaml") {
			continue
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return nil, err
		}
		var g GameRecipe
		if err := yaml.Unmarshal(b, &g); err != nil {
			return nil, fmt.Errorf("game recipe %s: %w", p, err)
		}
		if g.ID == "" {
			return nil, fmt.Errorf("game recipe %s: missing id", p)
		}
		if len(g.Platforms) == 0 {
			return nil, fmt.Errorf("game recipe %s: no platforms; it can never run", p)
		}
		if g.Passes < 1 {
			g.Passes = 3
		}
		switch g.RequiresSession {
		case "", "any", "game", "desktop":
		default:
			return nil, fmt.Errorf("game recipe %s: invalid requires_session %q (want game|desktop|any)", p, g.RequiresSession)
		}
		// normalize_to mirrors screendetect.Signature.NormalizeTo's two valid
		// values ("frame"/"" and "content"); validated here as a string
		// literal, not an imported constant, to keep this package's mirroring
		// of screendetect as pure data (see the Modal/Checkpoint doc
		// comments) rather than a real dependency on it. Caught at load time
		// rather than left to fail deep inside a run.
		validNormalizeTo := func(v string) bool {
			switch v {
			case "", "frame", "content":
				return true
			default:
				return false
			}
		}
		for _, plat := range g.Platforms {
			for _, m := range plat.Modals {
				if !validNormalizeTo(m.NormalizeTo) {
					return nil, fmt.Errorf("game recipe %s: modal %q: invalid normalize_to %q (want frame|content)", p, m.Name, m.NormalizeTo)
				}
			}
			for _, c := range plat.Checkpoints {
				if !validNormalizeTo(c.NormalizeTo) {
					return nil, fmt.Errorf("game recipe %s: checkpoint %q: invalid normalize_to %q (want frame|content)", p, c.Name, c.NormalizeTo)
				}
			}
		}
		out[g.ID] = g
	}
	return out, nil
}
