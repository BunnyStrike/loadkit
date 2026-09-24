// Command rigbench measures how a machine runs games.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/device"
	"github.com/bunnystrike/rigbench/internal/doctor"
	"github.com/bunnystrike/rigbench/internal/plan"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/profile"
	"github.com/bunnystrike/rigbench/internal/quarantine"
	"github.com/bunnystrike/rigbench/internal/schema"
	"github.com/bunnystrike/rigbench/internal/score"
	"github.com/bunnystrike/rigbench/internal/store"
	"github.com/bunnystrike/rigbench/internal/version"
)

// main dispatches on os.Args directly rather than the package-level flag
// package. It used to call flag.Parse() once up front and read flag.Args()
// for the subcommand - that worked only because no subcommand had flags of
// its own to parse. `run` does (--plan, --recipes, --bundles, --store,
// --tools, --storage-source, --ack-doctor), `doctor` does (--json), and
// `score` does (--store, --plan, --baseline, --baseline-platform, --device,
// --platform), and those flags live after the subcommand name (e.g. `rigbench run --plan
// foo.yaml`), which a single package-level flag.Parse() can't handle - it
// would try to parse "run" itself as a flag and stop. Each subcommand that
// needs flags gets its own flag.NewFlagSet, parsed from args[1:]; subcommands
// that take no flags (version, verify) are unaffected - they read positional
// args from os.Args exactly as before, just without the detour through the
// global flag package.
func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	args := os.Args[1:]

	// Skip loading keys for commands that don't consume them, so a malformed
	// RIGBENCH_SIGNING_KEY/RIGBENCH_TRUSTED_PUBKEY can never lock an operator
	// out of the very commands (keygen, version) needed to fix it. "sign" is
	// included too: it reads its own key via --key/$RIGBENCH_SIGNING_KEY inside
	// runSign and never touches bundle.SigningKey, so a malformed env var here
	// must not block a valid `rigbench sign --key <path>`.
	if args[0] != "keygen" && args[0] != "version" && args[0] != "sign" {
		if kp := os.Getenv("RIGBENCH_SIGNING_KEY"); kp != "" {
			seed, err := os.ReadFile(kp)
			if err != nil {
				fmt.Fprintln(os.Stderr, "rigbench: read signing key:", err)
				os.Exit(1)
			}
			priv, err := bundle.ParsePrivateKeyBase64(string(seed))
			if err != nil {
				fmt.Fprintln(os.Stderr, "rigbench:", err)
				os.Exit(1)
			}
			bundle.SigningKey = priv
		}
		if pk := os.Getenv("RIGBENCH_TRUSTED_PUBKEY"); pk != "" {
			pub, err := bundle.ParsePublicKeyBase64(pk)
			if err != nil {
				fmt.Fprintln(os.Stderr, "rigbench:", err)
				os.Exit(1)
			}
			bundle.TrustedKey = pub
		}
	}

	switch args[0] {
	case "version":
		fmt.Println(version.String())
	case "verify":
		if len(args) < 2 {
			fmt.Fprintln(os.Stderr, "usage: rigbench verify <bundle-dir>")
			os.Exit(2)
		}
		if err := bundle.Verify(args[1]); err != nil {
			fmt.Fprintln(os.Stderr, "rigbench:", err)
			os.Exit(1)
		}
		line, warn := verifyStatus(args[1])
		if warn != "" {
			fmt.Fprintln(os.Stderr, warn)
		}
		fmt.Println(line)
	case "reseal":
		if len(args) < 2 {
			fmt.Fprintln(os.Stderr, "usage: rigbench reseal <bundle-dir>")
			os.Exit(2)
		}
		if err := bundle.Reseal(args[1]); err != nil {
			fmt.Fprintln(os.Stderr, "rigbench:", err)
			os.Exit(1)
		}
		fmt.Printf("%s: resealed\n", args[1])
	case "input-selftest":
		os.Exit(runInputSelftest(args[1:]))
	case "input":
		os.Exit(runInput(args[1:]))
	case "import":
		os.Exit(runImport(args[1:]))
	case "keygen":
		os.Exit(runKeygen(args[1:]))
	case "sign":
		os.Exit(runSign(args[1:]))
	case "index":
		os.Exit(runIndex(args[1:]))
	case "push":
		runPush(args[1:])
	case "gamerun":
		os.Exit(runGamerun(args[1:]))
	case "limiters":
		os.Exit(runLimiters(args[1:]))
	case "map":
		os.Exit(runMap(args[1:]))
	case "route":
		os.Exit(runRoute(args[1:]))
	case "record":
		os.Exit(runRecord(args[1:]))
	case "suite":
		os.Exit(runSuite(args[1:]))
	case "soak":
		os.Exit(runSoak(args[1:]))
	case "ui":
		os.Exit(runUI(args[1:]))
	case "doctor":
		fs := flag.NewFlagSet("doctor", flag.ExitOnError)
		jsonOut := fs.Bool("json", false, "emit the report as JSON to stdout instead of the human-readable report")
		_ = fs.Parse(args[1:])

		wall := os.Getenv("RIGBENCH_WALL_METER_URL")
		rep := doctor.Run(os.DirFS("/"), wall)
		if *jsonOut {
			// Machine-readable mode: stdout gets ONLY the marshaled Report,
			// nothing else, so a caller (device-onboarding script, later a
			// website upload) can pipe this straight into a parser. Any
			// diagnostic about the marshal itself goes to stderr so it can
			// never land in the JSON stream.
			b, err := json.Marshal(rep)
			if err != nil {
				fmt.Fprintln(os.Stderr, "rigbench: marshaling doctor report:", err)
				os.Exit(1)
			}
			fmt.Println(string(b))
		} else {
			fmt.Print(rep.String())
		}
		// Exit code semantics are identical in both modes: non-zero when the
		// report has a failing check, zero otherwise. A script branches on
		// this exit code regardless of --json.
		if !rep.OK() {
			os.Exit(1)
		}
	case "run":
		fs := flag.NewFlagSet("run", flag.ExitOnError)
		planPath := fs.String("plan", "plans/tier0.yaml", "plan file")
		recipeDir := fs.String("recipes", "recipes", "recipe directory")
		bundleRoot := fs.String("bundles", "bundles", "where to write sealed bundles")
		storePath := fs.String("store", "index.sqlite", "sqlite index path")
		toolsRoot := fs.String("tools", "tools", "workload tools root; recipe workdirs resolve relative to this")
		storage := fs.String("storage-source", "internal", "internal|external")
		ack := fs.Bool("ack-doctor", false, "proceed despite doctor failures")
		_ = fs.Parse(args[1:])

		p, err := plan.Load(*planPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench:", err)
			os.Exit(1)
		}
		if err := plan.Execute(p, plan.Options{
			RecipeDir: *recipeDir, BundleRoot: *bundleRoot, StorePath: *storePath,
			ToolsRoot: *toolsRoot, WallURL: os.Getenv("RIGBENCH_WALL_METER_URL"),
			StorageSource: *storage, AckDoctor: *ack,
		}); err != nil {
			fmt.Fprintln(os.Stderr, "rigbench:", err)
			os.Exit(1)
		}
	case "score":
		fs := flag.NewFlagSet("score", flag.ExitOnError)
		storePath := fs.String("store", "index.sqlite", "sqlite index path")
		planPath := fs.String("plan", "plans/tier0.yaml", "plan defining the workload set")
		baseline := fs.String("baseline", "", "baseline device id (required)")
		basePlat := fs.String("baseline-platform", "", "baseline platform id (required)")
		// --device/--platform let a profile be built for a RECORDED device
		// from a different machine than the one under test - needed because
		// the index/corpus can live on a machine (e.g. the operator's Mac)
		// whose own device.Detect/platform.Detect would never match the
		// device actually benchmarked (e.g. a SteamOS box). Default to the
		// local machine's detected ids so the common case - scoring the
		// machine you're standing at - needs no extra flags.
		deviceID := fs.String("device", "", "device id to score (default: detect this machine)")
		platformID := fs.String("platform", "", "platform id to score (default: detect this machine)")
		// Quarantine lives beside the STORE rather than beside the code,
		// because it is data about one operator's corpus, not a property of
		// the tool. Defaulting to the store's directory means the exclusions
		// travel with the evidence they describe and survive `rigbench index`
		// rebuilds - the index is derived and rebuildable, this is not.
		quarantineDir := fs.String("quarantine", "", "directory of bundle-exclusion entries (default: quarantine.d beside --store)")
		_ = fs.Parse(args[1:])

		if *baseline == "" || *basePlat == "" {
			fmt.Fprintln(os.Stderr, "rigbench: --baseline and --baseline-platform are required; a score without a named baseline is meaningless")
			os.Exit(2)
		}

		p, err := plan.Load(*planPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench:", err)
			os.Exit(1)
		}
		st, err := store.Open(*storePath)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench:", err)
			os.Exit(1)
		}
		defer st.Close()

		devID, platID := *deviceID, *platformID
		if devID == "" || platID == "" {
			root := os.DirFS("/")
			if devID == "" {
				dev, err := device.Detect(root)
				if err != nil {
					fmt.Fprintln(os.Stderr, "rigbench:", err)
					os.Exit(1)
				}
				devID = dev.ID
			}
			if platID == "" {
				plat, err := platform.Detect(root)
				if err != nil {
					fmt.Fprintln(os.Stderr, "rigbench:", err)
					os.Exit(1)
				}
				platID = plat.ID
			}
		}

		qDir := *quarantineDir
		if qDir == "" {
			qDir = filepath.Join(filepath.Dir(*storePath), "quarantine.d")
		}
		q, err := quarantine.Load(qDir)
		if err != nil {
			// A malformed exclusion refuses rather than being skipped: a
			// skipped entry means a contaminated bundle silently scores,
			// which is the failure this whole mechanism exists to prevent.
			fmt.Fprintln(os.Stderr, "rigbench:", err)
			os.Exit(1)
		}
		opts := score.Options{MaxSpreadPct: p.MaxSpreadPct, RequiredPasses: p.Passes, Quarantine: q}

		prof, err := profile.Build(st, devID, platID, *baseline, *basePlat, p.Workloads, opts)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench:", err)
			os.Exit(1)
		}

		out, err := json.MarshalIndent(prof, "", "  ")
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench:", err)
			os.Exit(1)
		}
		// Validate before printing: a profile that does not satisfy the published
		// contract must never leave the tool, even to a terminal.
		if err := schema.ValidateProfile(out); err != nil {
			fmt.Fprintln(os.Stderr, "rigbench: profile failed schema validation:", err)
			os.Exit(1)
		}
		fmt.Println(string(out))
	default:
		fmt.Fprintf(os.Stderr, "rigbench: unknown command %q\n", args[0])
		usage()
		os.Exit(2)
	}
}

func usage() {
	fmt.Fprint(os.Stderr, `rigbench - measure how a machine runs games

usage: rigbench <command>

commands:
  version   print build identity
  verify    check a sealed bundle against its recorded hashes; reports
            whether it is unsigned, signed+verified, or signed+unverified
            (enforced/verified only when $RIGBENCH_TRUSTED_PUBKEY is set)
  reseal    migrate a pre-sidecar bundle by generating seal.json from its
            current manifest.json bytes; refuses (writes nothing) if any
            payload file no longer matches manifest.Files
  keygen    generate an Ed25519 signing keypair, writing the private key
            (base64 seed) to --out (default ~/.rigbench/signing.key, 0600,
            refuses to overwrite) and printing the public key to share as
            $RIGBENCH_TRUSTED_PUBKEY
  sign      sign an already-sealed bundle with a key from --key or
            $RIGBENCH_SIGNING_KEY (see 'rigbench keygen'); every seal path
            auto-signs when $RIGBENCH_SIGNING_KEY is set at startup, so
            'sign' is mainly for signing bundles sealed before a key existed
  doctor    probe this machine and report what is available
            (--json emits the report as JSON to stdout, nothing else)
  input-selftest
            create a virtual uinput device, emit a harmless test sequence, and
            tear it down, reporting each step (Linux only; see --keys)
  input send <step> [step...]
            replay a chosen input sequence on demand - proves a game reacts
            to synthetic input, and lets a menu route be tried interactively
            (--delay, --backend uinput|manual; see 'rigbench input send --help')
  input serve [--socket PATH] [--backend uinput|manual]
            open ONE keyboard+gamepad pair, hold it open, and execute step
            lines sent by 'input cmd' over a unix socket until 'quit' or
            SIGINT/SIGTERM - the persistent-device runner a real route (or
            screenshot-driven route authoring) needs, since 'input send'
            destroys its device every call (see 'rigbench input serve --help')
  input cmd [--socket PATH] <step...>
            send steps (or 'quit') to a running 'input serve' and print its
            ack (see 'rigbench input cmd --help')
  import    turn a MangoHud capture rigbench did not itself run (a menu-gated
            game benchmark, played and logged by hand) into a sealed, verified,
            indexed bundle stamped capture_source=imported
            (see 'rigbench import --help')
  index     rebuild the sqlite run index by re-verifying and re-recording
            sealed bundles from disk (--store; a bundle that fails
            verification or has no recoverable metrics is refused, never
            indexed with fabricated zeros; see 'rigbench index --help')
  gamerun   drive a benchmark-mode game through a settings ladder: write
            settings, launch, run the benchmark route N passes, import each
            result, next rung (requires 'rigbench input serve' running)
            (see 'rigbench gamerun --help')
  map       walk a running game's settings pages, read every graphics/display
            option via Workers AI vision, cross-check against the game's own
            config, and write a capabilities artifact + discovery.json
            (critical settings the config can't confirm are escalated to an
            inline confirm, attended, or needs_confirm, unattended;
            see 'rigbench map --help'); 'map review' resolves needs_confirm
            settings against fresh evidence (see 'rigbench map review --help')
  route nav drive the AI nav loop's observe→plan→act→verify engine to G1 (main
            menu) then G3 (gameplay), inside the save guard, so the game is
            never launched without the operator's real saves backed up first
            (see 'rigbench route nav --help'); 'route review' is the mandatory
            human trust gate over an AI-discovered route candidate: presents
            its evidence, walks a 5-item checklist, and on all-affirmed
            promotes it into routes/ + recipes/games/, else records a
            rejection (see 'rigbench route review --help')
  suite run --suite <file>
            run a whole matrix (titles x presets x variants x passes) through
            gamerun and emit ONE canonical run record per run - failures,
            skips and compat-only cells included - plus a run-set manifest
            rewritten after every cell (see 'rigbench suite run --help');
            'suite cells' prints the expanded matrix
  record    write canonical run records for already-sealed bundles
            (see 'rigbench record --help')
  soak      log temps/clocks/power/fan/noise on a continuous timeline CSV for
            hours, independent of any run; 'soak mark' / 'soak annotate'
            stamp an event into the CSV (see 'rigbench soak --help')
  run       execute a plan's workload matrix and seal evidence bundles
  score     print a scored device profile against a named baseline device
            (--device/--platform default to detecting this machine; pass
            them explicitly to score a recorded device from another machine)
  push      upload measured results to couchrig's ingest endpoint as verified
            benchmark rows (--url, --workloads, token from --token or
            $RIGBENCH_PUSH_TOKEN; --dry-run inspects the payload; see
            'rigbench push --help')
  ui        serve a local read-only JSON API over recipes/plans/routes/devices
            on 127.0.0.1 (not configurable - no auth, see 'rigbench ui --help')
`)
}
