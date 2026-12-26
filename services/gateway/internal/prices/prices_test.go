package prices

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDefaultLookup(t *testing.T) {
	tb := Default()
	cases := []struct {
		prov, model string
		want        Price
	}{
		{"ollama", "qwen3.5:9b", Price{0, 0}},
		{"mock", "anything", Price{0.5, 1.5}},
		{"openai", "gpt-4o-mini", Price{0.15, 0.60}},
		{"openai", "gpt-5", Price{1, 3}},
		{"other", "x", Price{1, 3}},
	}
	for _, c := range cases {
		if got := tb.Lookup(c.prov, c.model); got != c.want {
			t.Errorf("%s/%s = %+v want %+v", c.prov, c.model, got, c.want)
		}
	}
	if got := (Price{0.5, 1.5}).Cost(1000, 1000); got != 0.002 {
		t.Errorf("cost = %v", got)
	}
}

func TestOverrideFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "p.json")
	os.WriteFile(p, []byte(`{"openai/gpt-x":{"in":2,"out":4}}`), 0o600)
	tb, err := Load(p)
	if err != nil {
		t.Fatal(err)
	}
	if tb.Lookup("openai", "gpt-x") != (Price{2, 4}) || tb.Lookup("a", "b") != Conservative {
		t.Fatalf("bad override %+v", tb)
	}
	os.WriteFile(p, []byte(`{"x/*":{"in":-1,"out":0}}`), 0o600)
	if _, err := Load(p); err == nil {
		t.Fatal("negative price accepted")
	}
}
