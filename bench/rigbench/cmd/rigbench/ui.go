// This file backs `rigbench ui`. It is a thin main-package wrapper over
// internal/uiserver: flag parsing, path defaults, and starting the listener.
// Every behavior worth testing lives in uiserver, which is exercised with
// httptest and needs no listening socket.
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/bunnystrike/rigbench/internal/uiserver"
)

func runUI(args []string) int {
	fs := flag.NewFlagSet("ui", flag.ContinueOnError)
	port := fs.Int("port", 7777, "loopback port to listen on (the bind address is always 127.0.0.1 and is not configurable - this server starts processes on real hardware and has no auth)")
	recipes := fs.String("recipes", "recipes/games", "game recipe directory")
	routes := fs.String("routes", "routes", "route directory")
	plans := fs.String("plans", "plans", "plan directory")
	storePath := fs.String("store", "index.sqlite", "sqlite index path")
	// Same flag, same default text, as `rigbench score` (cmd/rigbench/main.go)
	// - deliberately not resolved here. Leaving it empty when unset and
	// letting uiserver.Server.quarantineDir apply the "quarantine.d beside
	// --store" default at request time (see internal/uiserver/runs.go) means
	// this flag's default can never drift from the CLI's own, because both
	// ultimately anchor to the same store path rather than to two separately
	// computed strings.
	quarantineDir := fs.String("quarantine", "", "directory of bundle-exclusion entries (default: quarantine.d beside --store)")
	devices := fs.String("devices", "", "device registry path (default ~/.rigbench/devices.json)")
	deviceHost := fs.String("device-host", "", "ssh host/alias of the device to drive; without it the server is read-only (browse results, cannot start runs)")
	remoteBin := fs.String("remote-bin", "/home/deck/rigbench-work/rigbench", "absolute path to rigbench on the device")
	remoteWork := fs.String("remote-work", "/home/deck/rigbench-work", "absolute path to the device's rigbench-work directory")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	devPath := *devices
	if devPath == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench ui: cannot resolve home dir for the device registry:", err)
			return 1
		}
		devPath = filepath.Join(home, ".rigbench", "devices.json")
	}

	cfg := uiserver.Config{
		RecipeDir: *recipes, RouteDir: *routes, PlanDir: *plans,
		StorePath: *storePath, DevicesPath: devPath,
		QuarantineDir: *quarantineDir,
	}
	if *deviceHost != "" {
		// The one seam that actually touches hardware: without --device-host
		// this server stays read-only (Launcher and Status are left nil, and
		// their endpoints answer 503 rather than panicking - see Config's
		// comment in server.go) - a corpus-browsing deployment on a machine
		// with no devices attached is a valid, supported mode, not a
		// half-configured one.
		ssh := uiserver.NewSSH(*deviceHost, *remoteBin, *remoteWork)
		cfg.Launcher, cfg.Status = ssh, ssh
	}
	srv := uiserver.New(cfg)

	fmt.Printf("rigbench ui: http://127.0.0.1:%d\n", *port)
	if err := srv.ListenAndServe(*port); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench ui:", err)
		return 1
	}
	return 0
}
