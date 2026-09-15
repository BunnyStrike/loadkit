package settings

import (
	"bufio"
	"os"
	"strings"
)

// ReadKeyValue parses a Key=Value config (the same shape WriteKeyValue
// writes) into a map. The key is the text before the first '=' (trimmed);
// the value is the text after it (trimmed). Lines with no '=' (section
// headers, comments, blanks) are ignored. This is the read half of the
// screen-vs-config cross-check: the mapper reads a setting off the screen,
// then confirms it against the value this returns.
func ReadKeyValue(path string) (map[string]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	out := map[string]string{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		eq := strings.IndexByte(line, '=')
		if eq < 0 {
			continue
		}
		key := strings.TrimSpace(line[:eq])
		val := strings.TrimSpace(line[eq+1:])
		out[key] = val
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	return out, nil
}
