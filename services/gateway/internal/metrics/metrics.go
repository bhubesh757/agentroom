// Package metrics is a tiny hand-written Prometheus text-format registry for
// the gateway's own counters and histogram (no client library).
package metrics

import (
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
	"sync"
)

// LatencyBuckets are the upper bounds (ms) of agentroom_gateway_latency_ms.
var LatencyBuckets = []float64{50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000, 120000}

type hist struct {
	counts []uint64 // per bucket, non-cumulative; last = +Inf
	sum    float64
	n      uint64
}

// Metrics holds all gateway series.
type Metrics struct {
	mu          sync.Mutex
	calls       map[[2]string]uint64 // provider,status
	embedCalls  map[[2]string]uint64
	cost        map[string]float64 // tenant
	capRefusals uint64
	latency     map[string]*hist // provider
}

// New returns an empty registry.
func New() *Metrics {
	return &Metrics{
		calls:      map[[2]string]uint64{},
		embedCalls: map[[2]string]uint64{},
		cost:       map[string]float64{},
		latency:    map[string]*hist{},
	}
}

// Call counts one upstream chat call; status is "ok" or "error".
func (m *Metrics) Call(provider, status string, latencyMs float64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.calls[[2]string{provider, status}]++
	h := m.latency[provider]
	if h == nil {
		h = &hist{counts: make([]uint64, len(LatencyBuckets)+1)}
		m.latency[provider] = h
	}
	i := sort.SearchFloat64s(LatencyBuckets, latencyMs) // first bound >= v
	h.counts[i]++
	h.sum += latencyMs
	h.n++
}

// Embed counts one upstream embed call.
func (m *Metrics) Embed(provider, status string) {
	m.mu.Lock()
	m.embedCalls[[2]string{provider, status}]++
	m.mu.Unlock()
}

// Cost adds USD spent by tenant.
func (m *Metrics) Cost(tenant string, usd float64) {
	m.mu.Lock()
	m.cost[tenant] += usd
	m.mu.Unlock()
}

// CapRefusal counts one 429 (or a fallback skipped by the cap).
func (m *Metrics) CapRefusal() {
	m.mu.Lock()
	m.capRefusals++
	m.mu.Unlock()
}

func esc(s string) string {
	return strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`).Replace(s)
}

func num(f float64) string { return strconv.FormatFloat(f, 'g', -1, 64) }

func sortedPairs(m map[[2]string]uint64) [][2]string {
	ks := make([][2]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Slice(ks, func(i, j int) bool {
		if ks[i][0] != ks[j][0] {
			return ks[i][0] < ks[j][0]
		}
		return ks[i][1] < ks[j][1]
	})
	return ks
}

// Write renders all series in Prometheus text exposition format 0.0.4.
func (m *Metrics) Write(w io.Writer) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var b strings.Builder

	b.WriteString("# HELP agentroom_gateway_calls_total Upstream chat calls by provider and result.\n# TYPE agentroom_gateway_calls_total counter\n")
	for _, k := range sortedPairs(m.calls) {
		fmt.Fprintf(&b, "agentroom_gateway_calls_total{provider=\"%s\",status=\"%s\"} %d\n", esc(k[0]), esc(k[1]), m.calls[k])
	}

	b.WriteString("# HELP agentroom_gateway_embed_calls_total Upstream embed calls by provider and result.\n# TYPE agentroom_gateway_embed_calls_total counter\n")
	for _, k := range sortedPairs(m.embedCalls) {
		fmt.Fprintf(&b, "agentroom_gateway_embed_calls_total{provider=\"%s\",status=\"%s\"} %d\n", esc(k[0]), esc(k[1]), m.embedCalls[k])
	}

	b.WriteString("# HELP agentroom_gateway_cost_usd_total USD spent on LLM calls by tenant.\n# TYPE agentroom_gateway_cost_usd_total counter\n")
	tenants := make([]string, 0, len(m.cost))
	for t := range m.cost {
		tenants = append(tenants, t)
	}
	sort.Strings(tenants)
	for _, t := range tenants {
		fmt.Fprintf(&b, "agentroom_gateway_cost_usd_total{tenant=\"%s\"} %s\n", esc(t), num(m.cost[t]))
	}

	b.WriteString("# HELP agentroom_gateway_cap_refusals_total Calls refused by the daily cost cap.\n# TYPE agentroom_gateway_cap_refusals_total counter\n")
	fmt.Fprintf(&b, "agentroom_gateway_cap_refusals_total %d\n", m.capRefusals)

	b.WriteString("# HELP agentroom_gateway_latency_ms Upstream chat call latency in milliseconds.\n# TYPE agentroom_gateway_latency_ms histogram\n")
	provs := make([]string, 0, len(m.latency))
	for p := range m.latency {
		provs = append(provs, p)
	}
	sort.Strings(provs)
	for _, p := range provs {
		h := m.latency[p]
		var cum uint64
		for i, ub := range LatencyBuckets {
			cum += h.counts[i]
			fmt.Fprintf(&b, "agentroom_gateway_latency_ms_bucket{provider=\"%s\",le=\"%s\"} %d\n", esc(p), num(ub), cum)
		}
		cum += h.counts[len(LatencyBuckets)]
		fmt.Fprintf(&b, "agentroom_gateway_latency_ms_bucket{provider=\"%s\",le=\"+Inf\"} %d\n", esc(p), cum)
		fmt.Fprintf(&b, "agentroom_gateway_latency_ms_sum{provider=\"%s\"} %s\n", esc(p), num(h.sum))
		fmt.Fprintf(&b, "agentroom_gateway_latency_ms_count{provider=\"%s\"} %d\n", esc(p), h.n)
	}
	io.WriteString(w, b.String())
}
