package settings

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"strings"
)

// WriteKeyValue is WriteKeyValueWith with no extra keys.
func WriteKeyValue(templatePath, triggerPath string, fieldMap map[string]string, rung Rung) (string, error) {
	return WriteKeyValueWith(templatePath, triggerPath, fieldMap, rung, nil)
}

// WriteKeyValueWith derives a benchmark trigger/settings file from a Key=Value
// template (e.g. Alien: Isolation's BENCHMARK_TEMPLATE.TXT). It replaces each
// mapped setting's value with the rung's value, then applies extra key=value
// overrides written verbatim (a recipe's limiters.game_settings, e.g.
// "Vertical Sync" -> "Off"), and writes the result to triggerPath, preserving
// the template's line ending, section headers, and every unmapped line.
// Returns the sha256 of the written bytes.
//
// Fails loud (writes nothing) if a rung field has no mapping, a mapped key is
// absent from the template, or an extra key is absent from the template — a
// silently dropped setting would make the bundle claim a rung it did not run,
// and a limiter silently not applied would make an "uncapped" run a lie. Keys
// are matched by the text before the first "=" (trimmed); section headers
// (lines with no "=") are left untouched.
func WriteKeyValueWith(templatePath, triggerPath string, fieldMap map[string]string, rung Rung, extra map[string]string) (string, error) {
	raw, err := os.ReadFile(templatePath)
	if err != nil {
		return "", err
	}
	eol := detectEOL(raw)

	// Resolve each rung field to a target key + string value.
	targets := map[string]string{} // key -> new value
	for field, val := range rung {
		key, ok := fieldMap[field]
		if !ok {
			return "", fmt.Errorf("settings: rung field %q has no mapping in the recipe's settings_map", field)
		}
		targets[key] = fmt.Sprint(val)
	}
	for key, val := range extra {
		targets[key] = val
	}

	lines := strings.Split(string(raw), eol)
	applied := map[string]bool{}
	for i, line := range lines {
		eq := strings.IndexByte(line, '=')
		if eq < 0 {
			continue // section header or blank
		}
		key := strings.TrimSpace(line[:eq])
		if v, want := targets[key]; want {
			lines[i] = line[:eq+1] + v
			applied[key] = true
		}
	}
	for key := range targets {
		if !applied[key] {
			return "", fmt.Errorf("settings: key %q not found in template %s", key, templatePath)
		}
	}

	out := []byte(strings.Join(lines, eol))
	if err := os.WriteFile(triggerPath, out, 0o644); err != nil {
		return "", err
	}
	sum := sha256.Sum256(out)
	return hex.EncodeToString(sum[:]), nil
}

// detectEOL returns the dominant line ending of raw: CRLF, then lone CR, then
// LF. Alien: Isolation's template is lone-CR; preserving it matters for a
// Windows game's parser.
func detectEOL(raw []byte) string {
	s := string(raw)
	if strings.Contains(s, "\r\n") {
		return "\r\n"
	}
	if strings.Contains(s, "\r") {
		return "\r"
	}
	return "\n"
}
