// Package settings writes a game's config file for one ladder rung. Verified on
// hardware (2026-07-23): Cyberpunk's UserSettings.json has no checksum and the
// game honors an externally written value at launch, so setting a rung is a
// matter of editing named value fields and relaunching. The runner hashes the
// written file so "ran at these settings" is a verified fact.
package settings

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
)

// Rung maps a ladder field name to its value for one rung.
type Rung map[string]interface{}

// Write edits the game's JSON config so each rung field's value replaces the
// value of the setting it maps to (fieldMap: rungField -> gameSettingName), then
// writes the file and returns the sha256 of the written bytes.
//
// It fails loudly if a rung field has no mapping, or a mapped setting name is
// absent from the config — a silently dropped setting would make the bundle
// claim a rung it did not actually apply.
func Write(configPath string, fieldMap map[string]string, rung Rung) (string, error) {
	b, err := os.ReadFile(configPath)
	if err != nil {
		return "", err
	}
	var doc map[string]interface{}
	if err := json.Unmarshal(b, &doc); err != nil {
		return "", fmt.Errorf("settings %s: not JSON: %w", configPath, err)
	}

	// Resolve each rung field to a target setting name.
	targets := map[string]interface{}{} // settingName -> new value
	for field, val := range rung {
		name, ok := fieldMap[field]
		if !ok {
			return "", fmt.Errorf("settings: rung field %q has no mapping in the recipe's settings_map", field)
		}
		targets[name] = val
	}

	data, ok := doc["data"].([]interface{})
	if !ok {
		return "", fmt.Errorf("settings %s: no data[] array", configPath)
	}
	applied := map[string]bool{}
	for _, g := range data {
		grp, ok := g.(map[string]interface{})
		if !ok {
			continue
		}
		opts, ok := grp["options"].([]interface{})
		if !ok {
			continue
		}
		for _, o := range opts {
			om, ok := o.(map[string]interface{})
			if !ok {
				continue
			}
			name, _ := om["name"].(string)
			if v, want := targets[name]; want {
				om["value"] = v
				applied[name] = true
			}
		}
	}
	for name := range targets {
		if !applied[name] {
			return "", fmt.Errorf("settings %s: setting %q not found in the config", configPath, name)
		}
	}

	out, err := json.MarshalIndent(doc, "", "    ")
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(configPath, out, 0o644); err != nil {
		return "", err
	}
	sum := sha256.Sum256(out)
	return hex.EncodeToString(sum[:]), nil
}
