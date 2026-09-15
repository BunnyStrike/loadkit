package settings

import (
	"os"
	"strings"
)

// ReadKeyValue parses a Key=Value config (the same shape WriteKeyValue
// writes) into a map. The key is the text before the first '=' (trimmed);
// the value is the text after it (trimmed). Lines with no '=' (section
// headers, comments, blanks) are ignored. Handles CRLF, lone CR, and LF
// line endings. This is the read half of the screen-vs-config cross-check:
// the mapper reads a setting off the screen, then confirms it against the
// value this returns.
func ReadKeyValue(path string) (map[string]string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	eol := detectEOL(raw)
	lines := strings.Split(string(raw), eol)
	out := map[string]string{}
	for _, line := range lines {
		eq := strings.IndexByte(line, '=')
		if eq < 0 {
			continue
		}
		key := strings.TrimSpace(line[:eq])
		val := strings.TrimSpace(line[eq+1:])
		out[key] = val
	}
	return out, nil
}
