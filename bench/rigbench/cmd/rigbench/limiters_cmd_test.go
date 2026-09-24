package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/limiters"
)

func alienLike() (gamerecipe.GameRecipe, gamerecipe.Platform) {
	return gamerecipe.GameRecipe{ID: "alien-isolation", Limiters: gamerecipe.Limiters{GameSettings: map[string]string{"Vertical Sync": "Off"}}},
		gamerecipe.Platform{RunMode: "proton"}
}

func TestLiftLimitersWritesDXVKAndReturnsTheGameOverrides(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "index.sqlite")
	r, p := alienLike()
	got, restore, err := liftLimiters(r, p, dir, store, "run-1", nil)
	if err != nil {
		t.Fatal(err)
	}
	if got.TriggerOverrides["Vertical Sync"] != "Off" || !got.GameLevel {
		t.Fatalf("game overrides missing: %+v", got)
	}
	if len(got.Labels) != 2 {
		t.Fatalf("want game + dxvk labels, got %v", got.Labels)
	}
	if _, err := os.Stat(filepath.Join(dir, "dxvk.conf")); err != nil {
		t.Fatal("dxvk.conf not written")
	}
	restore()
	if _, err := os.Stat(filepath.Join(dir, "dxvk.conf")); !os.IsNotExist(err) {
		t.Fatal("dxvk.conf not removed on restore")
	}
	if _, err := os.Stat(limiters.JournalPath(store)); !os.IsNotExist(err) {
		t.Fatal("journal left behind")
	}
}

func TestLiftLimitersWritesNoDXVKForANativeGame(t *testing.T) {
	dir := t.TempDir()
	r, _ := alienLike()
	got, restore, err := liftLimiters(r, gamerecipe.Platform{RunMode: "native"}, dir, filepath.Join(dir, "index.sqlite"), "run-1", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer restore()
	if len(got.Labels) != 1 {
		t.Fatalf("want only the game label, got %v", got.Labels)
	}
	if _, err := os.Stat(filepath.Join(dir, "dxvk.conf")); !os.IsNotExist(err) {
		t.Fatal("wrote dxvk.conf for a native game")
	}
}

func TestRestoreLimitersResolvesALeftoverJournal(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "index.sqlite")
	p := filepath.Join(dir, "dxvk.conf")
	if err := limiters.Apply(limiters.JournalPath(store), "crashed-run", []limiters.Override{{Label: "dxvk: syncInterval", Path: p, Content: []byte("x")}}); err != nil {
		t.Fatal(err)
	}
	if err := restoreLimiters(limiters.JournalPath(store), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatal("leftover override not removed")
	}
}

func TestLimitersRestoreCommand(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "index.sqlite")
	p := filepath.Join(dir, "dxvk.conf")
	if err := limiters.Apply(limiters.JournalPath(store), "r", []limiters.Override{{Label: "l", Path: p, Content: []byte("x")}}); err != nil {
		t.Fatal(err)
	}
	if code := runLimiters([]string{"restore", "--store", store}); code != 0 {
		t.Fatalf("exit %d", code)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatal("not restored")
	}
}
