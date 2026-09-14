package steamenv

import (
	"errors"
	"testing"
	"testing/fstest"
)

const acf = `"AppState"
{
	"appid"		"214490"
	"Universe"		"1"
	"name"		"Alien: Isolation"
	"StateFlags"		"4"
	"installdir"		"Alien Isolation"
	"buildid"		"11386660"
	"LastOwner"		"76561197969473924"
}
`

const libraryFolders = `"libraryfolders"
{
	"0"
	{
		"path"		"/home/deck/.local/share/Steam"
		"label"		""
	}
	"1"
	{
		"path"		"/run/media/deck/SDCARD"
		"label"		""
		"apps"
		{
			"620"		"12345"
		}
	}
}
`

func TestBuildIDFromDefaultLibrary(t *testing.T) {
	root := fstest.MapFS{
		"home/deck/.local/share/Steam/steamapps/appmanifest_214490.acf": &fstest.MapFile{Data: []byte(acf)},
	}
	got, err := BuildID(root, "home/deck/.local/share/Steam/steamapps", "214490")
	if err != nil {
		t.Fatal(err)
	}
	if got != "11386660" {
		t.Fatalf("BuildID = %q, want 11386660", got)
	}
}

func TestBuildIDFollowsLibraryFolders(t *testing.T) {
	root := fstest.MapFS{
		"home/deck/.local/share/Steam/steamapps/libraryfolders.vdf": &fstest.MapFile{Data: []byte(libraryFolders)},
		"run/media/deck/SDCARD/steamapps/appmanifest_620.acf": &fstest.MapFile{Data: []byte(
			"\"AppState\"\n{\n\t\"appid\"\t\t\"620\"\n\t\"buildid\"\t\t\"7777\"\n}\n")},
	}
	got, err := BuildID(root, "home/deck/.local/share/Steam/steamapps", "620")
	if err != nil {
		t.Fatal(err)
	}
	if got != "7777" {
		t.Fatalf("BuildID = %q, want 7777 (from the second library folder)", got)
	}
}

func TestBuildIDMissingIsNotFound(t *testing.T) {
	root := fstest.MapFS{}
	_, err := BuildID(root, "home/deck/.local/share/Steam/steamapps", "1")
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound", err)
	}
}

func TestProtonVersionParsesTimestampAndName(t *testing.T) {
	root := fstest.MapFS{
		"home/deck/.local/share/Steam/steamapps/compatdata/1817070/version": &fstest.MapFile{Data: []byte("1719954646 proton-9.0-4\n")},
	}
	got, err := ProtonVersion(root, "home/deck/.local/share/Steam/steamapps", "1817070")
	if err != nil {
		t.Fatal(err)
	}
	if got != "proton-9.0-4" {
		t.Fatalf("ProtonVersion = %q, want proton-9.0-4", got)
	}
}

func TestProtonVersionSingleTokenIsItself(t *testing.T) {
	root := fstest.MapFS{
		"s/compatdata/1/version": &fstest.MapFile{Data: []byte("GE-Proton9-27\n")},
	}
	got, err := ProtonVersion(root, "s", "1")
	if err != nil || got != "GE-Proton9-27" {
		t.Fatalf("ProtonVersion = %q, %v", got, err)
	}
}

func TestProtonVersionMissingIsNotFound(t *testing.T) {
	_, err := ProtonVersion(fstest.MapFS{}, "s", "1")
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound", err)
	}
}

func TestProtonVersionEmptyFileIsNotFound(t *testing.T) {
	root := fstest.MapFS{"s/compatdata/1/version": &fstest.MapFile{Data: []byte("  \n")}}
	_, err := ProtonVersion(root, "s", "1")
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound (an empty file says nothing)", err)
	}
}

func TestParseLibraryFolderPaths(t *testing.T) {
	got := parseLibraryFolderPaths(libraryFolders)
	want := []string{"/home/deck/.local/share/Steam", "/run/media/deck/SDCARD"}
	if len(got) != len(want) {
		t.Fatalf("paths = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("paths = %v, want %v", got, want)
		}
	}
}
