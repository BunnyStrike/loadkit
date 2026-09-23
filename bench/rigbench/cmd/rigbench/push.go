// This file backs `rigbench push` - uploading a scored device+platform to
// couchrig.com's ingest endpoint (POST /api/rigbench/ingest) as MEASURED
// benchmark rows.
//
// push is the network boundary that `score` deliberately is not: score prints
// rigbench's native profile to a terminal (or a file); push translates that
// data into couchrig's wire contract and sends it under a runner token. The
// translation lives in internal/couchrig, which owns couchrig's enum
// vocabulary and NEVER guesses an unmappable value into a neighbouring enum.
//
// What push sends per workload: the aggregate (fps_avg, 1% low, bundle hashes,
// pass count) + one manifest (run_id, bundle_hash, normalized settings). A
// device-level rig_index is included ONLY when a baseline is supplied - a
// rig_index without a named baseline is meaningless (spec §B3), so absent is
// the honest default. It is also omitted, with a warning naming the cause,
// when a baseline WAS supplied but one of the requested workloads has more
// than one comparable population: rig_index is a composite across every
// workload, and folding in a population nobody chose would be a number that
// doesn't say what it claims - see the --baseline handling below. Platform
// os/session come from live detection (accurate when push runs ON the box
// that benched); version provenance rigbench does not yet capture is sent
// empty, which lands the row PENDING on couchrig rather than APPROVED on a
// fabricated version.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/couchrig"
	"github.com/bunnystrike/rigbench/internal/device"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/plan"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/profile"
	"github.com/bunnystrike/rigbench/internal/quarantine"
	"github.com/bunnystrike/rigbench/internal/score"
	"github.com/bunnystrike/rigbench/internal/store"
)

func runPush(args []string) {
	fs := flag.NewFlagSet("push", flag.ExitOnError)
	storePath := fs.String("store", "index.sqlite", "sqlite index path")
	deviceID := fs.String("device", "", "device id to push (default: detect this machine)")
	platformID := fs.String("platform", "", "platform id to push (default: detect this machine)")
	workloadsCSV := fs.String("workloads", "", "comma-separated workload ids to push (required unless --plan)")
	planPath := fs.String("plan", "", "plan whose workloads to push (alternative to --workloads)")
	baseline := fs.String("baseline", "", "baseline device id - REQUIRED to include a rig_index; omit to push per-game numbers with no device index")
	basePlat := fs.String("baseline-platform", "", "baseline platform id (required with --baseline)")
	maxSpread := fs.Float64("max-spread-pct", 5, "max fps spread across passes before an aggregate is marked invalid")
	url := fs.String("url", "", "couchrig ingest URL, e.g. https://couchrig.com/api/rigbench/ingest (required)")
	token := fs.String("token", "", "runner upload token (rbk_...); if empty, read from --token-env")
	tokenEnv := fs.String("token-env", "RIGBENCH_PUSH_TOKEN", "env var holding the runner token when --token is empty")
	upscaling := fs.String("upscaling", "", "override upscaling for workloads whose FSR tier rigbench cannot map confidently (a couchrig value: none|fsr-quality|fsr-balanced|fsr-performance)")
	preset := fs.String("preset", "", "preset label for a workload whose recipe records none - some games (Alien: Isolation) have no preset concept in their settings file, only individual quality keys. A preset IN the manifest always wins; this is the fallback. couchrig publishes it verbatim, so state what the run actually used.")
	proton := fs.String("proton", "", "Proton version for these runs (e.g. \"GE-Proton9-27\"), or \"native\" for a game with NO Proton in the loop (a native Linux build). rigbench does not capture this at bench time and couchrig needs it to APPROVE a verified row - state it or the row stays pending. Do NOT leave it empty for a native game: empty means \"not recorded\", which is why a native title could never be approved.")
	dryRun := fs.Bool("dry-run", false, "print the payload that WOULD be posted and exit - no network, no token needed")
	// Quarantine lives beside the STORE rather than beside the code, because
	// it is data about one operator's corpus, not a property of the tool.
	// Defaulting to the store's directory means the exclusions travel with
	// the evidence they describe and survive `rigbench index` rebuilds - the
	// index is derived and rebuildable, this is not. Same convention as
	// `rigbench score`.
	quarantineDir := fs.String("quarantine", "", "directory of bundle-exclusion entries (default: quarantine.d beside --store)")
	recipeDir := fs.String("recipes", "recipes/games", "game recipe dir (superbench validated_builds gate)")
	_ = fs.Parse(args)

	if *url == "" && !*dryRun {
		fatal("--url is required (or use --dry-run to inspect the payload)")
	}
	if (*baseline == "") != (*basePlat == "") {
		fatal("--baseline and --baseline-platform must be given together")
	}

	// A placeholder --proton would satisfy couchrig's non-empty provenance check
	// and approve a row whose runtime nobody can check. Refuse it here rather than
	// let it become a published number.
	protonVersion, protonOK := couchrig.NormalizeProton(*proton)
	if !protonOK {
		fatal("--proton %q says nothing about what actually ran. Pass the pinned build (e.g. \"GE-Proton9-27\"), or %q if the game is a native Linux build with no Proton in the loop.", *proton, couchrig.NativeProton)
	}

	// Workload set: explicit --workloads, else a --plan, else refuse (pushing
	// "everything" silently would ship whatever happens to be indexed).
	//
	// requiredPasses travels with the workload set: a --plan names a pass
	// count that Aggregate_ enforces as a floor; --workloads carries no such
	// number, so requiredPasses stays 0 and only the unconfigurable 2-pass
	// minimum inside Aggregate_ applies. That gap is real (a plan's stricter
	// floor is silently absent), so it is warned about below rather than left
	// for an operator to discover by reading Aggregate_'s source.
	//
	// workloads is []plan.Workload, not []string, because that is what carries
	// the population constraints SelectRuns needs. A --plan entry can name
	// settings/cache_warmed/primed and pin one population on a corpus with
	// several; a --workloads entry cannot, so it becomes a bare
	// plan.Workload{ID: id} whose Filter() is the zero Filter - it still
	// compiles against the same SelectRuns call, it just cannot narrow
	// anything, so it refuses (see the ambiguity handling below) on any
	// workload with more than one comparable population.
	var workloads []plan.Workload
	var requiredPasses int
	switch {
	case *workloadsCSV != "":
		for _, w := range strings.Split(*workloadsCSV, ",") {
			if w = strings.TrimSpace(w); w != "" {
				workloads = append(workloads, plan.Workload{ID: w})
			}
		}
	case *planPath != "":
		p, err := plan.Load(*planPath)
		if err != nil {
			fatal(err.Error())
		}
		workloads = p.Workloads
		requiredPasses = p.Passes
	default:
		fatal("one of --workloads or --plan is required")
	}
	if len(workloads) == 0 {
		fatal("no workloads to push")
	}
	// --workloads carries no pass count, so only the 2-pass floor inside
	// Aggregate_ applies. Say so rather than letting the weaker gate be
	// invisible.
	if requiredPasses == 0 {
		warn("no --plan given: only the 2-pass minimum applies, not a plan's pass count")
	}

	st, err := store.Open(*storePath)
	if err != nil {
		fatal(err.Error())
	}
	defer st.Close()

	// A malformed exclusion refuses rather than being skipped: a skipped
	// entry means a contaminated bundle silently gets published to couchrig,
	// which is the exact failure this mechanism exists to prevent.
	qDir := *quarantineDir
	if qDir == "" {
		qDir = filepath.Join(filepath.Dir(*storePath), "quarantine.d")
	}
	q, err := quarantine.Load(qDir)
	if err != nil {
		fatal(err.Error())
	}

	devID, platID := resolveDevicePlatform(*deviceID, *platformID)

	// Recipes load lazily, only when a superbench row is actually present, so
	// pushing other titles never depends on the recipe directory existing.
	var recipes map[string]gamerecipe.GameRecipe
	var recipesErr error
	loadRecipes := func() (map[string]gamerecipe.GameRecipe, error) {
		if recipes == nil && recipesErr == nil {
			recipes, recipesErr = gamerecipe.Load(*recipeDir)
		}
		return recipes, recipesErr
	}

	// The superbench validated-build gate runs ONCE, here, before rig_index
	// (below) and before the per-workload publish loop - see
	// gateWorkloadsForSuperbench for why a single choke point matters: an
	// unvalidated build excluded from the loop's publish list must also be
	// excluded from --baseline's rig_index, and there being one filtered
	// `workloads` both consumers read is what guarantees that, rather than
	// two independent gate checks that could silently drift apart.
	var pushed, skipped int
	var refusedSuperbench []superbenchRefusal
	workloads, refusedSuperbench = gateWorkloadsForSuperbench(st, devID, platID, workloads, q, *recipeDir, loadRecipes)
	for _, r := range refusedSuperbench {
		warn("skip %s: %v", r.WorkloadID, r.Err)
		skipped++
	}

	// Platform environment: os/session from live detection (accurate on the box
	// that benched). Version fields rigbench does not capture stay empty.
	plat := couchrig.Platform{ProtonVersion: protonVersion}
	if info, err := platform.Detect(os.DirFS("/")); err == nil {
		if o, ok := couchrig.NormalizeOS(info.OS); ok {
			plat.OS = o
		}
		plat.Session = info.Session
		plat.SteamOSVersion = info.SteamOSVersion
		plat.MesaVersion = info.MesaVersion
		plat.SteamOSBuildID = info.SteamOSBuildID
		plat.SteamOSBranch = info.SteamOSBranch
	}

	payload := couchrig.Payload{
		Profile:   couchrig.Profile{Aggregates: map[string]couchrig.Aggregate{}},
		Platform:  plat,
		Manifests: nil,
	}

	// rig_index only when a baseline is supplied. profile.Build takes the
	// same []plan.Workload the per-workload loop below uses, so a --plan
	// constraint that pins one population applies identically to the
	// rig_index and to the per-workload figures - there is no second, looser
	// path here that could disagree with the loop about which population it
	// meant.
	//
	// profile.Build treats an ambiguous population as fatal, and that is
	// correct FOR IT: it produces one profile spanning every workload, so a
	// workload whose population nobody chose has no honest way to fold into
	// that single number. push is not building one number, though - it is
	// about to walk the same workloads individually and publish whichever
	// ones it can, so the same ambiguity here must not take the whole run
	// down with it. rig_index is a composite across every workload; if one
	// workload's population was never chosen, the index would either
	// silently drop it or silently pick an arbitrary population to fold in -
	// both are a number that doesn't say what it claims. So: warn, name the
	// workload and how to pin it, leave payload.Profile.RigIndex nil (which
	// couchrig.Profile already marshals as an absent field, not a fabricated
	// zero - see its omitempty), and fall through to the per-workload loop
	// below so an ambiguous baseline computation does not silence workloads
	// that were never ambiguous in the first place. Any OTHER error from
	// Build - a malformed store, no runs for this device/platform at all -
	// still has no honest partial answer and stays fatal.
	if *baseline != "" {
		// profile.Build also reads the BASELINE's rows for every workload, so
		// the superbench gate must hold there too: an unvalidated or dev build
		// on the baseline device would otherwise feed the published rig_index.
		// Only the rig_index input is baseline-gated - `workloads` (this
		// device's own data, published by the loop below) is left alone.
		indexWorkloads, baseRefused := gateWorkloadsForSuperbench(st, *baseline, *basePlat, workloads, q, *recipeDir, loadRecipes)
		for _, r := range baseRefused {
			warn("rig_index: leaving out %s: baseline %s/%s: %v", r.WorkloadID, *baseline, *basePlat, r.Err)
		}
		prof, err := profile.Build(st, devID, platID, *baseline, *basePlat, indexWorkloads, score.Options{MaxSpreadPct: *maxSpread, RequiredPasses: requiredPasses, Quarantine: q})
		if err != nil {
			var amb *store.AmbiguousPopulationError
			if !errors.As(err, &amb) {
				fatal(err.Error())
			}
			warn("rig_index omitted: %v; pin it with a --plan workload entry", err)
		} else {
			ri := prof.RigIndex
			payload.Profile.RigIndex = &ri
		}
	}

	for _, wl := range workloads {
		// wl.Filter() is the zero Filter for a bare --workloads entry (no
		// settings/cache/primed to narrow with) and an operator-authored
		// constraint for a --plan entry. Either way, more than one comparable
		// population surviving the filter is the SAME failure this whole
		// change exists to stop: publishing rows[0].Manifest as "the"
		// representative settings for a workload that actually has several
		// populations was a coin flip across whichever row sorted first. push
		// fails toward "no number" here rather than pool them - but unlike
		// score, which produces exactly one profile and so must abort
		// outright, push already tolerates a workload it cannot label
		// honestly (no couchrig resolution tier, no preset - see the skip
		// gates below). An unchosen population joins that same path: warn,
		// skip, keep publishing the workloads that ARE unambiguous, and tell
		// the operator --plan is how to pin one. Refusing the whole push
		// because one workload was ambiguous would be worse than publishing
		// the rest and saying plainly what was left out.
		rows, _, err := st.SelectRuns(devID, platID, wl.ID, wl.Filter())
		if err != nil {
			var amb *store.AmbiguousPopulationError
			if errors.As(err, &amb) {
				warn("skip %s: %v; pin it with a --plan workload entry", wl.ID, err)
				skipped++
				continue
			}
			// NoPopulationError is the ordinary "nothing indexed yet" case
			// RunsFor used to report as a zero-length slice, so it is warned
			// and skipped the same way rather than falling through to
			// pushAggregate's own (now unreachable for this case) empty-rows
			// message.
			var none *store.NoPopulationError
			if errors.As(err, &none) {
				warn("skip %s: %v", wl.ID, err)
				skipped++
				continue
			}
			fatal(err.Error())
		}
		// SelectRuns returning without error guarantees rows is non-empty (a
		// population exists only because rows do), so the only way
		// pushAggregate can now report "nothing to publish" is every
		// surviving pass being quarantined.
		agg, rep, ok := pushAggregate(rows,
			score.Options{MaxSpreadPct: *maxSpread, RequiredPasses: requiredPasses, Quarantine: q})
		if !ok {
			warn("skip %s: all %d indexed passes are quarantined", wl.ID, len(rows))
			skipped++
			continue
		}
		m := rep.Manifest // representative settings/run_id/bundle_hash for the workload - non-quarantined, see pushAggregate

		// The superbench gate already ran, once, above (gateWorkloadsForSuperbench)
		// - workloads is its allowed subset, so no unvalidated build reaches here.
		// nonQuarantined is still needed for the zone aggregate below.
		nonQuarantined := filterQuarantined(rows, q)

		res, resOK := couchrig.NormalizeResolution(m.Settings["resolution"])
		if !resOK {
			warn("skip %s: resolution %q has no couchrig tier (1080p/1440p/4k) - won't mislabel it", wl.ID, m.Settings["resolution"])
			skipped++
			continue
		}
		pre, preOK := resolvePreset(m.Settings, *preset)
		if !preOK {
			warn("skip %s: no preset in the manifest settings and no --preset given (couchrig requires one)", wl.ID)
			skipped++
			continue
		}
		up, ok := resolveUpscaling(m.Settings, *upscaling)
		if !ok {
			warn("skip %s: upscaling %q(quality %q) has no confident couchrig tier - pass --upscaling to state it", wl.ID, m.Settings["upscaler"], m.Settings["upscaler_quality"])
			skipped++
			continue
		}

		// Both warnings sit AFTER the three skip gates above, not beside the
		// aggregate that produced them: a workload skipped for an unmappable
		// resolution, preset or upscaler publishes nothing, and telling an
		// operator what was excluded from a figure that is not going anywhere
		// - or worse, saying "publishing" about it - would be describing an
		// upload that does not happen.
		//
		// A PARTIAL exclusion was previously invisible here; only the
		// all-quarantined case warned at all, so a pass count simply dropped
		// with nothing saying why. "You never captured enough passes" and
		// "you captured enough, some were excluded" call for two different
		// operator actions, and this is the line that distinguishes them.
		if n := len(agg.Excluded); n > 0 {
			warn("%s: %d of %d indexed passes excluded by quarantine; the published figure is folded from %d",
				wl.ID, n, len(rows), agg.NPasses)
		}
		// An invalid aggregate is still uploaded - couchrig receives valid:
		// false and decides what to do with it - but couchrig.Aggregate has no
		// field for the REASON, so without this line the one place that
		// sentence exists (score.Aggregate.InvalidReason) never reaches the
		// operator running the push.
		if !agg.Valid {
			warn("%s: publishing an INVALID aggregate: %s", wl.ID, agg.InvalidReason)
		}

		var low *float64
		if agg.FPS1PercentLow > 0 {
			l := agg.FPS1PercentLow
			low = &l
		}
		payload.Profile.Aggregates[wl.ID] = couchrig.Aggregate{
			FPSAvg: agg.FPSAvg, FPS1PctLow: low, BundleHashes: agg.BundleHashes, Valid: agg.Valid,
			Zones: aggregateZones(nonQuarantined),
		}
		payload.Manifests = append(payload.Manifests, couchrig.Manifest{
			RunID: m.RunID, Workload: wl.ID, BundleHash: m.Settings["bundle_hash"], // fallback below
			SteamBuildID: m.SteamBuildID, CaptureTool: m.CaptureTool,
			CaptureSource: m.CaptureSource, Scene: m.Scenario,
			Settings: couchrig.Settings{Resolution: res, Preset: pre, Upscaling: up},
		})
		// bundle_hash: prefer the aggregate's first hash (the sealed pass), not a
		// settings key that isn't there.
		if len(agg.BundleHashes) > 0 {
			payload.Manifests[len(payload.Manifests)-1].BundleHash = agg.BundleHashes[0]
		}
		pushed++
	}

	if len(payload.Manifests) == 0 {
		fatal("nothing to push: every requested workload was skipped (see warnings above)")
	}

	if *dryRun {
		out, _ := json.MarshalIndent(payload, "", "  ")
		fmt.Println(string(out))
		fmt.Fprintf(os.Stderr, "rigbench push: DRY RUN - %d workload(s) ready, %d skipped; not posted\n", pushed, skipped)
		return
	}

	tok := *token
	if tok == "" {
		tok = os.Getenv(*tokenEnv)
	}
	if tok == "" {
		fatal("no runner token: pass --token or set $%s", *tokenEnv)
	}

	resp, err := couchrig.Post(nil, *url, tok, payload, bundle.SigningKey)
	if err != nil {
		fatal(err.Error())
	}
	fmt.Printf("rigbench push: %d written, %d skipped (couchrig), %d skipped (local)\n", resp.Written, len(resp.Skipped), skipped)
	for _, s := range resp.Skipped {
		fmt.Printf("  couchrig skipped %s: %s\n", s.Workload, s.Reason)
	}
	if resp.Idempotent {
		fmt.Println("  (idempotent: this exact bundle was already ingested)")
	}
	if resp.BundleURL != "" {
		fmt.Printf("  bundle: %s\n", resp.BundleURL)
	}
}

// pushAggregate turns one workload's indexed rows into the two things push
// publishes for it: the FIGURE, and the MANIFEST that stands beside it as the
// run that produced it. They are derived from two DIFFERENT slices, and that
// is the whole point of this function existing.
//
// The figure is folded from the RAW rows. score.Aggregate_ does its own
// quarantine filtering - deliberately, so no call site can forget - but it
// can only report what it excluded if it is handed the rows that get
// excluded. push used to pre-filter them away, which left a.Excluded empty
// and quarantineNote(0) returning "": for one identical corpus, `score`
// reported "2 of 3 required passes (1 excluded by quarantine)" while `push`
// reported "2 of 3 required passes". Same number, with the part that tells an
// operator which action to take - capture another pass, or review the
// exclusion - silently removed.
//
// The manifest comes from the FILTERED rows. push publishes one
// representative run per workload (run id, bundle hash, steam build id,
// settings) and Aggregate_ has no say in that choice; handed the raw slice,
// the first row could be the quarantined pass, which would attach
// contaminated provenance to a clean figure. So the two must not be read off
// the same slice, and ok is false when nothing survives the filter - a
// workload whose every pass is quarantined is skipped by the caller rather
// than published as an empty aggregate.
func pushAggregate(rows []store.Row, opts score.Options) (score.Aggregate, store.Row, bool) {
	kept := filterQuarantined(rows, opts.Quarantine)
	if len(kept) == 0 {
		return score.Aggregate{}, store.Row{}, false
	}
	return score.Aggregate_(rows, opts), kept[0], true
}

// filterQuarantined drops excluded rows. It is deliberately a SECOND filter,
// on top of the one inside score.Aggregate_: that one governs the figure,
// this one governs provenance. See pushAggregate, its only caller, for why
// both are needed.
func filterQuarantined(rows []store.Row, q quarantine.Set) []store.Row {
	kept := make([]store.Row, 0, len(rows))
	for _, r := range rows {
		if _, excluded := q.Excluded(r.Manifest.BundleHash); excluded {
			continue
		}
		kept = append(kept, r)
	}
	return kept
}

// resolveUpscaling picks the couchrig upscaling value: a confident normalization
// wins; otherwise an explicit operator override is used; a present-but-unmappable
// upscaler with no override is refused (ok=false) rather than guessed.
func resolveUpscaling(settings map[string]string, override string) (string, bool) {
	v, confident, present := couchrig.NormalizeUpscaling(settings)
	if confident {
		return v, true
	}
	if override != "" {
		return override, true
	}
	if !present {
		return "none", true // genuinely no upscaler recorded -> native
	}
	return "", false
}

// resolvePreset picks the preset couchrig publishes. A preset recorded in the
// manifest is what the run actually wrote and always wins; the operator flag is
// only a fallback for games whose settings file has no preset concept at all
// (Alien: Isolation sets Level of Detail / ShadowMapping / Particles individually
// and never names a preset). Neither present -> refused, so a row can never be
// published with an invented preset.
func resolvePreset(settings map[string]string, override string) (string, bool) {
	if v := strings.TrimSpace(settings["preset"]); v != "" {
		return v, true
	}
	if v := strings.TrimSpace(override); v != "" {
		return v, true
	}
	return "", false
}

func resolveDevicePlatform(dev, plat string) (string, string) {
	if dev != "" && plat != "" {
		return dev, plat
	}
	root := os.DirFS("/")
	if dev == "" {
		d, err := device.Detect(root)
		if err != nil {
			fatal(err.Error())
		}
		dev = d.ID
	}
	if plat == "" {
		p, err := platform.Detect(root)
		if err != nil {
			fatal(err.Error())
		}
		plat = p.ID
	}
	return dev, plat
}

func fatal(format string, a ...any) {
	fmt.Fprintf(os.Stderr, "rigbench push: "+format+"\n", a...)
	os.Exit(1)
}

func warn(format string, a ...any) {
	fmt.Fprintf(os.Stderr, "rigbench push: "+format+"\n", a...)
}
