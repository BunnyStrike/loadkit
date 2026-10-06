package gamerun

import "testing"

func TestExpandHome(t *testing.T) {
	if got := ExpandHome("{home}/superbench/superbench.x86_64", "/home/deck"); got != "/home/deck/superbench/superbench.x86_64" {
		t.Errorf("ExpandHome = %q", got)
	}
	if got := ExpandHome("{steamapps}/common/X", "/home/deck"); got != "{steamapps}/common/X" {
		t.Errorf("ExpandHome touched another placeholder: %q", got)
	}
}
