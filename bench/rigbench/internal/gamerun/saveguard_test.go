package gamerun

import (
	"errors"
	"testing"
)

type fakeGuard struct {
	calls       []string
	failDisable bool
}

func (f *fakeGuard) Recover() error            { f.calls = append(f.calls, "recover"); return nil }
func (f *fakeGuard) Install(dir string) error  { f.calls = append(f.calls, "install"); return nil }
func (f *fakeGuard) Restore() error            { f.calls = append(f.calls, "restore"); return nil }
func (f *fakeGuard) Disable() error {
	f.calls = append(f.calls, "disable")
	if f.failDisable {
		return errors.New("cloud stuck on")
	}
	return nil
}
func (f *fakeGuard) Enable() error { f.calls = append(f.calls, "enable"); return nil }

func TestWithSaveGuardOrdering(t *testing.T) {
	g := &fakeGuard{}
	ran := false
	err := WithSaveGuard(g, g, "/scratch", func() error { ran = true; g.calls = append(g.calls, "body"); return nil })
	if err != nil {
		t.Fatalf("err = %v", err)
	}
	if !ran {
		t.Fatal("body did not run")
	}
	want := []string{"recover", "disable", "install", "body", "restore", "enable"}
	if len(g.calls) != len(want) {
		t.Fatalf("calls = %v, want %v", g.calls, want)
	}
	for i := range want {
		if g.calls[i] != want[i] {
			t.Fatalf("calls = %v, want %v", g.calls, want)
		}
	}
}

func TestWithSaveGuardRefusesWhenCloudCannotDisable(t *testing.T) {
	g := &fakeGuard{failDisable: true}
	ran := false
	err := WithSaveGuard(g, g, "/scratch", func() error { ran = true; return nil })
	if err == nil {
		t.Fatal("want refusal error when cloud cannot be disabled")
	}
	if ran {
		t.Fatal("body must NOT run when cloud cannot be disabled")
	}
	// Must not have installed the scratch save.
	for _, c := range g.calls {
		if c == "install" {
			t.Fatal("must not install after a failed cloud disable")
		}
	}
}

func TestWithSaveGuardRestoresOnBodyError(t *testing.T) {
	g := &fakeGuard{}
	bodyErr := errors.New("boom")
	err := WithSaveGuard(g, g, "/scratch", func() error { return bodyErr })
	if !errors.Is(err, bodyErr) {
		t.Fatalf("err = %v, want bodyErr", err)
	}
	// restore + enable must still have run (deferred).
	var sawRestore, sawEnable bool
	for _, c := range g.calls {
		if c == "restore" {
			sawRestore = true
		}
		if c == "enable" {
			sawEnable = true
		}
	}
	if !sawRestore || !sawEnable {
		t.Fatalf("restore/enable must run on body error; calls = %v", g.calls)
	}
}
