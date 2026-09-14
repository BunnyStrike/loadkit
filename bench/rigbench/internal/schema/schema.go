// Package schema embeds and enforces the published rigbench result contract.
// These field names are consumed by couchrig, Games Revealed and loadkit from
// P2 onward - changing one is a breaking change to a published contract.
//
// The canonical schema files live under internal/schema/v1/ (go:embed cannot
// reach outside its own package directory, so they cannot live at the
// repo-root schema/v1/ that external consumers read from). `make build` runs
// a copy step that mirrors this directory to repo-root schema/v1/ so the two
// never drift - see the Makefile's schema-sync target.
package schema

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v5"
)

//go:embed v1/manifest.schema.json
var manifestSchemaJSON []byte

//go:embed v1/metrics.schema.json
var metricsSchemaJSON []byte

//go:embed v1/profile.schema.json
var profileSchemaJSON []byte

//go:embed v1/record.schema.json
var recordSchemaJSON []byte

var (
	once           sync.Once
	manifestSchema *jsonschema.Schema
	metricsSchema  *jsonschema.Schema
	profileSchema  *jsonschema.Schema
	recordSchema   *jsonschema.Schema
	compileErr     error
)

func compile() {
	c := jsonschema.NewCompiler()
	if err := c.AddResource("manifest.json", bytes.NewReader(manifestSchemaJSON)); err != nil {
		compileErr = err
		return
	}
	if err := c.AddResource("metrics.json", bytes.NewReader(metricsSchemaJSON)); err != nil {
		compileErr = err
		return
	}
	if err := c.AddResource("profile.json", bytes.NewReader(profileSchemaJSON)); err != nil {
		compileErr = err
		return
	}
	if err := c.AddResource("record.json", bytes.NewReader(recordSchemaJSON)); err != nil {
		compileErr = err
		return
	}
	if manifestSchema, compileErr = c.Compile("manifest.json"); compileErr != nil {
		return
	}
	if metricsSchema, compileErr = c.Compile("metrics.json"); compileErr != nil {
		return
	}
	if profileSchema, compileErr = c.Compile("profile.json"); compileErr != nil {
		return
	}
	recordSchema, compileErr = c.Compile("record.json")
}

// ValidateManifest checks a manifest document against schema v1.
func ValidateManifest(doc []byte) error {
	return validate(doc, func() *jsonschema.Schema { return manifestSchema })
}

// ValidateMetrics checks a metrics document against schema v1.
func ValidateMetrics(doc []byte) error {
	return validate(doc, func() *jsonschema.Schema { return metricsSchema })
}

// ValidateProfile checks a profile document against schema v1.
func ValidateProfile(doc []byte) error {
	return validate(doc, func() *jsonschema.Schema { return profileSchema })
}

// ValidateRecord checks a canonical run record against schema v1.
func ValidateRecord(doc []byte) error {
	return validate(doc, func() *jsonschema.Schema { return recordSchema })
}

func validate(doc []byte, pick func() *jsonschema.Schema) error {
	once.Do(compile)
	if compileErr != nil {
		return fmt.Errorf("schema compile: %w", compileErr)
	}
	var v interface{}
	if err := json.Unmarshal(doc, &v); err != nil {
		return fmt.Errorf("schema: document is not JSON: %w", err)
	}
	return pick().Validate(v)
}
