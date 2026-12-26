// Package prices holds the USD-per-1M-token price table used for cost caps
// and metering. Lookup order: "provider/model", then "provider/*", then "*".
package prices

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"os"
)

//go:embed prices.json
var defaultJSON []byte

// Price is USD per 1M tokens.
type Price struct {
	In  float64 `json:"in"`
	Out float64 `json:"out"`
}

// Table maps "provider/model", "provider/*" or "*" to a price.
type Table map[string]Price

// Conservative is used when a table has no "*" entry.
var Conservative = Price{In: 1.00, Out: 3.00}

// Default returns the embedded price table.
func Default() Table {
	t, err := Parse(defaultJSON)
	if err != nil {
		panic("embedded prices.json invalid: " + err.Error())
	}
	return t
}

// Load returns the table from path, or the embedded default when path is "".
func Load(path string) (Table, error) {
	if path == "" {
		return Default(), nil
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read prices: %w", err)
	}
	return Parse(b)
}

// Parse decodes and validates a price table.
func Parse(b []byte) (Table, error) {
	var t Table
	if err := json.Unmarshal(b, &t); err != nil {
		return nil, fmt.Errorf("parse prices: %w", err)
	}
	for k, p := range t {
		if p.In < 0 || p.Out < 0 || math.IsNaN(p.In) || math.IsNaN(p.Out) || math.IsInf(p.In, 0) || math.IsInf(p.Out, 0) {
			return nil, fmt.Errorf("prices: %q has a negative or invalid price", k)
		}
	}
	if _, ok := t["*"]; !ok {
		t["*"] = Conservative
	}
	return t, nil
}

// Lookup returns the price for provider/model.
func (t Table) Lookup(provider, model string) Price {
	if p, ok := t[provider+"/"+model]; ok {
		return p
	}
	if p, ok := t[provider+"/*"]; ok {
		return p
	}
	if p, ok := t["*"]; ok {
		return p
	}
	return Conservative
}

// Cost returns USD for the given token counts.
func (p Price) Cost(tokensIn, tokensOut int) float64 {
	return Round(float64(tokensIn)*p.In/1e6 + float64(tokensOut)*p.Out/1e6)
}

// Round trims float noise to 1e-10 USD.
func Round(x float64) float64 { return math.Round(x*1e10) / 1e10 }
