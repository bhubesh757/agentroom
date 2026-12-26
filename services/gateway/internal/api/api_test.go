package api

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"agentroom/gateway/internal/ledger"
	"agentroom/gateway/internal/metrics"
	"agentroom/gateway/internal/prices"
	"agentroom/gateway/internal/providers"
)

const secret = "test-gateway-secret"

type syncBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuf) Write(p []byte) (int, error) { s.mu.Lock(); defer s.mu.Unlock(); return s.b.Write(p) }
func (s *syncBuf) String() string              { s.mu.Lock(); defer s.mu.Unlock(); return s.b.String() }

type env struct {
	t      *testing.T
	srv    *httptest.Server
	led    *ledger.Ledger
	logs   *syncBuf
	path   string
	ollama string
}

func newEnv(t *testing.T, ollamaURL string) *env {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ledger.json")
	led, err := ledger.New(path)
	if err != nil {
		t.Fatal(err)
	}
	logs := &syncBuf{}
	log := slog.New(slog.NewJSONHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	if ollamaURL == "" {
		ollamaURL = "http://127.0.0.1:1"
	}
	reg := providers.NewRegistry(providers.Config{OllamaURL: ollamaURL, OpenAIURL: ollamaURL + "/v1", ChatTimeout: 3 * time.Second, EmbedTimeout: 3 * time.Second})
	s, err := New(secret, led, prices.Default(), reg, metrics.New(), log)
	if err != nil {
		t.Fatal(err)
	}
	h := httptest.NewServer(s.Handler())
	t.Cleanup(h.Close)
	return &env{t: t, srv: h, led: led, logs: logs, path: path, ollama: ollamaURL}
}

func (e *env) do(method, path, auth string, body any) (int, map[string]any) {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		if s, ok := body.(string); ok {
			rd = strings.NewReader(s)
		} else {
			b, _ := json.Marshal(body)
			rd = bytes.NewReader(b)
		}
	}
	req, _ := http.NewRequest(method, e.srv.URL+path, rd)
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	json.Unmarshal(raw, &out)
	return resp.StatusCode, out
}

func (e *env) post(path string, body any) (int, map[string]any) {
	return e.do("POST", path, "Bearer "+secret, body)
}

func chatBody(provider, model string, cap float64, extra map[string]any) map[string]any {
	b := map[string]any{
		"tenant_id": "org_1", "agent_id": "ag_1", "provider": provider, "model": model,
		"messages": []map[string]string{
			{"role": "system", "content": "You are Coder.\nTOOLS: write_file, run_tests"},
			{"role": "user", "content": "Write add(a, b) in hello.py"},
		},
		"max_tokens": 512, "cap_usd_per_day": cap,
	}
	for k, v := range extra {
		b[k] = v
	}
	return b
}

func TestAuth(t *testing.T) {
	e := newEnv(t, "")
	for _, a := range []string{"", "Bearer wrong", "Basic " + secret, "Bearer " + secret + "x", secret} {
		if code, body := e.do("POST", "/v1/chat", a, chatBody("mock", "m", 1, nil)); code != 401 || body["error"] != "unauthorized" {
			t.Errorf("auth %q -> %d %v", a, code, body)
		}
	}
	if code, _ := e.do("GET", "/v1/usage?tenant_id=org_1", "Bearer wrong", nil); code != 401 {
		t.Error("usage without auth")
	}
	if code, _ := e.do("POST", "/v1/embed", "", map[string]any{"provider": "mock", "input": []string{"x"}}); code != 401 {
		t.Error("embed without auth")
	}
	if code, _ := e.do("POST", "/v1/chat", "bearer "+secret, chatBody("mock", "m", 1, nil)); code != 200 {
		t.Error("lowercase bearer scheme refused")
	}
	if code, body := e.do("GET", "/healthz", "", nil); code != 200 || body["ok"] != true {
		t.Error("healthz")
	}
	if _, err := New("", nil, nil, nil, nil, nil); err == nil {
		t.Error("empty secret accepted")
	}
}

func TestBadRequests(t *testing.T) {
	e := newEnv(t, "")
	cases := []map[string]any{
		chatBody("nope", "m", 1, nil),
		chatBody("mock", "", 1, nil),
		chatBody("mock", "m", -1, nil),
		chatBody("mock", "m", 1, map[string]any{"tenant_id": ""}),
		chatBody("mock", "m", 1, map[string]any{"messages": []any{}}),
		chatBody("mock", "m", 1, map[string]any{"messages": []map[string]string{{"role": "tool", "content": "x"}}}),
		chatBody("mock", "m", 1, map[string]any{"max_tokens": -5}),
		chatBody("mock", "m", 1, map[string]any{"base_url": "file:///etc/passwd"}),
		chatBody("mock", "m", 1, map[string]any{"fallback": map[string]any{"provider": "x", "model": "y"}}),
	}
	missingCap := chatBody("mock", "m", 1, nil)
	delete(missingCap, "cap_usd_per_day")
	cases = append(cases, missingCap)
	for i, c := range cases {
		if code, body := e.post("/v1/chat", c); code != 400 || body["error"] != "bad_request" {
			t.Errorf("case %d -> %d %v", i, code, body)
		}
	}
	if code, _ := e.post("/v1/chat", "{not json"); code != 400 {
		t.Error("bad json")
	}
	big := `{"tenant_id":"` + strings.Repeat("a", MaxBody) + `"}`
	if code, _ := e.post("/v1/chat", big); code != 413 {
		t.Errorf("body limit -> %d", code)
	}
	if code, _ := e.do("GET", "/v1/chat", "Bearer "+secret, nil); code != 405 {
		t.Errorf("GET /v1/chat -> %d", code)
	}
	if code, _ := e.do("GET", "/v1/usage", "Bearer "+secret, nil); code != 400 {
		t.Error("usage without tenant")
	}
}

func TestMockProtocolOverHTTP(t *testing.T) {
	e := newEnv(t, "")
	body := chatBody("mock", "mock-1", 1, nil)
	msgs := body["messages"].([]map[string]string)
	var contents []string
	for i := 0; i < 3; i++ {
		body["messages"] = msgs
		code, out := e.post("/v1/chat", body)
		if code != 200 {
			t.Fatalf("turn %d: %d %v", i, code, out)
		}
		c := out["content"].(string)
		contents = append(contents, c)
		msgs = append(msgs, map[string]string{"role": "assistant", "content": c}, map[string]string{"role": "user", "content": "ok"})
		if out["provider"] != "mock" || out["model"] != "mock-1" || out["used_fallback"] != false {
			t.Fatalf("fields %v", out)
		}
		for _, k := range []string{"tokens_in", "tokens_out", "cost_usd", "latency_ms", "spent_today_usd"} {
			if _, ok := out[k]; !ok {
				t.Fatalf("missing %s", k)
			}
		}
	}
	if !strings.HasPrefix(contents[0], `{"thought":"step 0","tool":"write_file"`) ||
		contents[1] != `{"thought":"step 1","tool":"run_tests","args":{}}` ||
		contents[2] != `{"thought":"done","final":"Finished: used write_file, run_tests"}` {
		t.Fatalf("sequence %q", contents)
	}
	b := chatBody("mock", "m", 1, map[string]any{"messages": []map[string]string{{"role": "user", "content": "MEETING: who does what?"}}})
	if _, out := e.post("/v1/chat", b); out["content"] != providers.MeetingReply {
		t.Fatalf("meeting %v", out["content"])
	}
	b["messages"] = []map[string]string{{"role": "user", "content": "SUMMARIZE: we agreed on X"}}
	if _, out := e.post("/v1/chat", b); out["content"] != "Summary: we agreed on X" {
		t.Fatalf("summarize %v", out["content"])
	}
	// Cost: mock price 0.50/1.50 per 1M on chars/4 tokens.
	_, out := e.post("/v1/chat", b)
	tin, tout := out["tokens_in"].(float64), out["tokens_out"].(float64)
	want := prices.Round(tin*0.5/1e6 + tout*1.5/1e6)
	if out["cost_usd"].(float64) != want {
		t.Fatalf("cost %v want %v", out["cost_usd"], want)
	}
}

func TestCapRefusalBeforeUpstream(t *testing.T) {
	var hits atomic.Int64
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		io.WriteString(w, `{"choices":[{"message":{"content":"x"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}`)
	}))
	defer up.Close()
	e := newEnv(t, up.URL)
	// Unknown openai model → conservative 1.00/3.00; max_tokens 512 alone costs 0.001536 > cap 0.001.
	code, out := e.post("/v1/chat", chatBody("openai", "gpt-unknown", 0.001, map[string]any{"base_url": up.URL + "/v1", "api_key": "sk-x"}))
	if code != 429 || out["error"] != "cost_cap" || out["cap_usd"] != 0.001 || out["spent_today_usd"] != 0.0 {
		t.Fatalf("%d %v", code, out)
	}
	est := out["estimate_usd"].(float64)
	if math.Abs(est-(float64(providers.EstimateTokens(len("You are Coder.\nTOOLS: write_file, run_tests")+len("Write add(a, b) in hello.py")))*1/1e6+512*3/1e6)) > 1e-12 {
		t.Fatalf("estimate %v", est)
	}
	if hits.Load() != 0 {
		t.Fatal("upstream was called despite cap")
	}
	// Cap 0: free ollama passes, paid mock refused (and also never reaches anything).
	if code, _ := e.post("/v1/chat", chatBody("mock", "m", 0, nil)); code != 429 {
		t.Fatalf("mock under cap 0 -> %d", code)
	}
	// Fallback also refused by cap when primary fails: 502 with cap note, fallback upstream not hit.
	code, out = e.post("/v1/chat", chatBody("ollama", "qwen", 0, map[string]any{
		"base_url": "http://127.0.0.1:1",
		"fallback": map[string]any{"provider": "openai", "model": "gpt-4o-mini", "base_url": up.URL + "/v1", "api_key": "sk-x"},
	}))
	if code != 502 || out["error"] != "upstream" || !strings.Contains(out["detail"].(string), "cost cap") {
		t.Fatalf("fallback cap -> %d %v", code, out)
	}
	if hits.Load() != 0 {
		t.Fatal("fallback upstream hit despite cap")
	}
	if !strings.Contains(get(t, e.srv.URL+"/metrics"), "agentroom_gateway_cap_refusals_total 3") {
		t.Fatal("cap refusal metric")
	}
}

func TestCapAccumulates(t *testing.T) {
	e := newEnv(t, "")
	b := chatBody("mock", "m", 0.0015, map[string]any{"max_tokens": 100}) // est ≈ 0.000168 per call
	n := 0
	for i := 0; i < 50; i++ {
		code, _ := e.post("/v1/chat", b)
		if code == 429 {
			break
		}
		n++
	}
	if n == 0 || n >= 50 {
		t.Fatalf("calls before cap = %d", n)
	}
	rows := e.led.Usage("org_1", e.led.Today())
	if rows[0].SpentUSD > 0.0015 {
		t.Fatalf("spent %v over cap", rows[0].SpentUSD)
	}
}

func get(t *testing.T, u string) string {
	resp, err := http.Get(u)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return string(b)
}

func fakeOllama(t *testing.T, fail *atomic.Bool) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fail != nil && fail.Load() {
			w.WriteHeader(500)
			io.WriteString(w, `{"error":"model crashed"}`)
			return
		}
		switch r.URL.Path {
		case "/api/chat":
			io.WriteString(w, `{"message":{"role":"assistant","content":"hi from ollama"},"prompt_eval_count":20,"eval_count":4,"done":true}`)
		case "/api/embed":
			var req struct {
				Input []string `json:"input"`
			}
			json.NewDecoder(r.Body).Decode(&req)
			v := make([][]float64, len(req.Input))
			for i := range v {
				v[i] = make([]float64, 768)
				v[i][i] = 1
			}
			json.NewEncoder(w).Encode(map[string]any{"embeddings": v})
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestOllamaThroughGateway(t *testing.T) {
	up := fakeOllama(t, nil)
	e := newEnv(t, up.URL)
	code, out := e.post("/v1/chat", chatBody("ollama", "qwen3.5:9b", 0, nil))
	if code != 200 || out["content"] != "hi from ollama" || out["tokens_in"] != 20.0 || out["tokens_out"] != 4.0 || out["cost_usd"] != 0.0 {
		t.Fatalf("%d %v", code, out)
	}
	code, out = e.post("/v1/embed", map[string]any{"provider": "ollama", "model": "nomic-embed-text", "input": []string{"a", "b"}})
	if code != 200 || out["dim"] != 768.0 || len(out["embeddings"].([]any)) != 2 {
		t.Fatalf("embed %d %v", code, out["dim"])
	}
}

func TestFallback(t *testing.T) {
	var fail atomic.Bool
	fail.Store(true)
	up := fakeOllama(t, &fail)
	e := newEnv(t, up.URL)
	b := chatBody("ollama", "qwen", 1, map[string]any{"fallback": map[string]any{"provider": "mock", "model": "mock-fb"}})
	code, out := e.post("/v1/chat", b)
	if code != 200 || out["used_fallback"] != true || out["provider"] != "mock" || out["model"] != "mock-fb" {
		t.Fatalf("%d %v", code, out)
	}
	// Without fallback → 502 upstream with detail.
	delete(b, "fallback")
	code, out = e.post("/v1/chat", b)
	if code != 502 || out["error"] != "upstream" || !strings.Contains(out["detail"].(string), "500") {
		t.Fatalf("no fallback %d %v", code, out)
	}
	// Both fail → 502.
	b["fallback"] = map[string]any{"provider": "ollama", "model": "other"}
	code, out = e.post("/v1/chat", b)
	if code != 502 || !strings.Contains(out["detail"].(string), "fallback ollama") {
		t.Fatalf("both fail %d %v", code, out)
	}
	// Failed calls leave no spend and no dangling reservation.
	rows := e.led.Usage("org_1", e.led.Today())
	if len(rows) != 1 || rows[0].Calls != 1 {
		t.Fatalf("rows %+v", rows)
	}
	if _, spent, _ := e.led.Reserve("org_1", "ag_1", 0, 1); spent != rows[0].SpentUSD {
		t.Fatalf("dangling reservation: spent %v vs %v", spent, rows[0].SpentUSD)
	}
	// Primary recovers → no fallback.
	fail.Store(false)
	b["fallback"] = map[string]any{"provider": "mock", "model": "m"}
	if _, out = e.post("/v1/chat", b); out["used_fallback"] != false || out["provider"] != "ollama" {
		t.Fatalf("recovered %v", out)
	}
	m := get(t, e.srv.URL+"/metrics")
	for _, w := range []string{`agentroom_gateway_calls_total{provider="ollama",status="error"} 4`, `agentroom_gateway_calls_total{provider="mock",status="ok"} 1`, `agentroom_gateway_calls_total{provider="ollama",status="ok"} 1`} {
		if !strings.Contains(m, w) {
			t.Errorf("metrics missing %s\n%s", w, m)
		}
	}
}

func TestNoSecretsInLogs(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(401)
		io.WriteString(w, `{"error":{"message":"Incorrect API key provided: `+strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")+`"}}`)
	}))
	defer up.Close()
	e := newEnv(t, "")
	const key = "sk-SUPER-SECRET-KEY-123"
	const content = "PRIVATE-PROMPT-CONTENT-xyz"
	b := chatBody("openai", "gpt-4o-mini", 1, map[string]any{
		"base_url": up.URL, "api_key": key,
		"messages": []map[string]string{{"role": "user", "content": content}},
	})
	code, out := e.post("/v1/chat", b)
	if code != 502 || strings.Contains(out["detail"].(string), key) {
		t.Fatalf("%d %v", code, out)
	}
	b["provider"], b["model"] = "mock", "m"
	if code, _ := e.post("/v1/chat", b); code != 200 {
		t.Fatal("mock call failed")
	}
	e.post("/v1/embed", map[string]any{"provider": "openai", "model": "e", "base_url": up.URL, "api_key": key, "input": []string{content}})
	logs := e.logs.String()
	if logs == "" {
		t.Fatal("no logs captured")
	}
	for _, bad := range []string{key, content, secret} {
		if strings.Contains(logs, bad) {
			t.Fatalf("log leaked %q:\n%s", bad, logs)
		}
	}
	for _, want := range []string{`"tenant":"org_1"`, `"agent":"ag_1"`, `"provider":"mock"`, `"cost_usd"`, `"tokens_in"`} {
		if !strings.Contains(logs, want) {
			t.Errorf("log missing %s", want)
		}
	}
}

func TestEmbedMock(t *testing.T) {
	e := newEnv(t, "")
	code, out := e.post("/v1/embed", map[string]any{"provider": "mock", "model": "nomic-embed-text", "input": []string{"add two numbers", "add two integers", "the weather is sunny", "add two numbers"}})
	if code != 200 || out["dim"] != 768.0 {
		t.Fatalf("%d %v", code, out)
	}
	raw := out["embeddings"].([]any)
	vec := func(i int) []float64 {
		a := raw[i].([]any)
		v := make([]float64, len(a))
		for j := range a {
			v[j] = a[j].(float64)
		}
		return v
	}
	dot := func(a, b []float64) (s float64) {
		for i := range a {
			s += a[i] * b[i]
		}
		return
	}
	a, rel, unrel, same := vec(0), vec(1), vec(2), vec(3)
	if len(a) != 768 || math.Abs(dot(a, a)-1) > 1e-9 {
		t.Fatal("not unit 768")
	}
	if dot(a, same) < 1-1e-12 || !(dot(a, rel) > dot(a, unrel)) {
		t.Fatalf("cos related %v unrelated %v", dot(a, rel), dot(a, unrel))
	}
	if code, _ := e.post("/v1/embed", map[string]any{"provider": "mock", "input": []string{}}); code != 400 {
		t.Error("empty input accepted")
	}
	if code, _ := e.post("/v1/embed", map[string]any{"provider": "ollama", "input": []string{"x"}}); code != 400 {
		t.Error("ollama without model accepted")
	}
	if code, out := e.post("/v1/embed", map[string]any{"provider": "ollama", "model": "m", "input": []string{"x"}}); code != 502 || out["error"] != "upstream" {
		t.Errorf("unreachable ollama embed -> %d", code)
	}
}

func TestUsageTenantScoping(t *testing.T) {
	e := newEnv(t, "")
	for _, ta := range [][2]string{{"org_1", "ag_1"}, {"org_1", "ag_1"}, {"org_1", "ag_2"}, {"org_2", "ag_9"}} {
		if code, _ := e.post("/v1/chat", chatBody("mock", "m", 1, map[string]any{"tenant_id": ta[0], "agent_id": ta[1]})); code != 200 {
			t.Fatal("chat failed")
		}
	}
	code, out := e.do("GET", "/v1/usage?tenant_id=org_1", "Bearer "+secret, nil)
	if code != 200 || out["day"] != time.Now().UTC().Format("2006-01-02") {
		t.Fatalf("%d %v", code, out)
	}
	agents := out["agents"].([]any)
	if len(agents) != 2 {
		t.Fatalf("agents %v", agents)
	}
	a1 := agents[0].(map[string]any)
	if a1["agent_id"] != "ag_1" || a1["calls"] != 2.0 || a1["spent_usd"].(float64) <= 0 || a1["tokens_in"].(float64) <= 0 || a1["tokens_out"].(float64) <= 0 {
		t.Fatalf("ag_1 %v", a1)
	}
	for _, a := range agents {
		if a.(map[string]any)["agent_id"] == "ag_9" {
			t.Fatal("org_2 leaked into org_1 usage")
		}
	}
	_, out = e.do("GET", "/v1/usage?tenant_id=org_none", "Bearer "+secret, nil)
	if l, ok := out["agents"].([]any); !ok || len(l) != 0 {
		t.Fatalf("empty tenant must give [] not null: %v", out)
	}
	// Snapshot reload keeps it.
	led2, err := ledger.New(e.path)
	if err != nil || len(led2.Usage("org_1", led2.Today())) != 2 {
		t.Fatalf("reload %v", err)
	}
	m := get(t, e.srv.URL+"/metrics")
	if !strings.Contains(m, `agentroom_gateway_cost_usd_total{tenant="org_2"}`) || !strings.Contains(m, `agentroom_gateway_latency_ms_bucket{provider="mock",le="+Inf"} 4`) {
		t.Fatalf("metrics:\n%s", m)
	}
}

func TestConcurrentChatsRespectCap(t *testing.T) {
	e := newEnv(t, "")
	// Each call estimate ≈ 0.000785 (mock, 512 max_tokens); cap fits 3.
	b := chatBody("mock", "m", 0.0025, nil)
	var wg sync.WaitGroup
	var ok, refused atomic.Int64
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			code, _ := e.post("/v1/chat", b)
			if code == 200 {
				ok.Add(1)
			} else if code == 429 {
				refused.Add(1)
			}
		}()
	}
	wg.Wait()
	if ok.Load()+refused.Load() != 20 || ok.Load() < 3 {
		t.Fatalf("ok=%d refused=%d", ok.Load(), refused.Load())
	}
	if s := e.led.Usage("org_1", e.led.Today())[0].SpentUSD; s > 0.0025 {
		t.Fatalf("spent %v > cap", s)
	}
}
