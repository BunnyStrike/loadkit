package version

import (
	"strings"
	"testing"
)

func TestStringIncludesVersion(t *testing.T) {
	got := String()
	if got == "" {
		t.Fatal("String() returned empty")
	}
	if !strings.Contains(got, Version) {
		t.Fatalf("String() = %q, want it to contain Version %q", got, Version)
	}
}

func TestFull(t *testing.T) {
	Commit = ""
	if Full() != Version {
		t.Errorf("Full() with no commit = %q, want bare base %q", Full(), Version)
	}
	Commit = "ab12cd"
	defer func() { Commit = "" }()
	if got := Full(); got != Version+"+ab12cd" {
		t.Errorf("Full() with commit = %q, want %q", got, Version+"+ab12cd")
	}
}
