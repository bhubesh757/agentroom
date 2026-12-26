package metrics

import (
	"strings"
	"testing"
)

func TestWrite(t *testing.T) {
	m := New()
	m.Call("mock", "ok", 3)
	m.Call("mock", "ok", 700)
	m.Call("ollama", "error", 200000)
	m.Cost("org_1", 0.25)
	m.Cost("org_\"x", 1)
	m.CapRefusal()
	m.Embed("mock", "ok")
	var b strings.Builder
	m.Write(&b)
	out := b.String()
	for _, want := range []string{
		`agentroom_gateway_calls_total{provider="mock",status="ok"} 2`,
		`agentroom_gateway_calls_total{provider="ollama",status="error"} 1`,
		`agentroom_gateway_cost_usd_total{tenant="org_1"} 0.25`,
		`agentroom_gateway_cost_usd_total{tenant="org_\"x"} 1`,
		`agentroom_gateway_cap_refusals_total 1`,
		`agentroom_gateway_embed_calls_total{provider="mock",status="ok"} 1`,
		`agentroom_gateway_latency_ms_bucket{provider="mock",le="50"} 1`,
		`agentroom_gateway_latency_ms_bucket{provider="mock",le="1000"} 2`,
		`agentroom_gateway_latency_ms_bucket{provider="mock",le="+Inf"} 2`,
		`agentroom_gateway_latency_ms_bucket{provider="ollama",le="120000"} 0`,
		`agentroom_gateway_latency_ms_bucket{provider="ollama",le="+Inf"} 1`,
		`agentroom_gateway_latency_ms_count{provider="mock"} 2`,
		`agentroom_gateway_latency_ms_sum{provider="mock"} 703`,
		"# TYPE agentroom_gateway_latency_ms histogram",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in\n%s", want, out)
		}
	}
}
