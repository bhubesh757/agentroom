package providers

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func sys(tools string) Message {
	return Message{Role: "system", Content: "You are Coder.\nTOOLS: " + tools + "\nReply JSON."}
}

func TestMockToolSequenceThenFinal(t *testing.T) {
	m := Mock{}
	msgs := []Message{sys("write_file, run_tests, frobnicate"), {Role: "user", Content: "Write add()"}}
	want := []string{
		`{"thought":"step 0","tool":"write_file","args":{"path":"hello.py","content":"def add(a, b):\n    return a + b\n"}}`,
		`{"thought":"step 1","tool":"run_tests","args":{}}`,
		`{"thought":"step 2","tool":"frobnicate","args":{}}`,
		`{"thought":"done","final":"Finished: used write_file, run_tests, frobnicate"}`,
	}
	for i, w := range want {
		r, err := m.Chat(context.Background(), ChatRequest{Messages: msgs})
		if err != nil {
			t.Fatal(err)
		}
		if r.Content != w {
			t.Fatalf("turn %d:\n got %s\nwant %s", i, r.Content, w)
		}
		var v map[string]any
		if err := json.Unmarshal([]byte(r.Content), &v); err != nil {
			t.Fatalf("turn %d not JSON: %v", i, err)
		}
		msgs = append(msgs, Message{Role: "assistant", Content: r.Content}, Message{Role: "user", Content: "tool result: ok"})
	}
}

func TestMockAllCanned(t *testing.T) {
	m := Mock{}
	for tool, args := range Canned {
		r := m.Reply([]Message{sys(tool), {Role: "user", Content: "go"}})
		if !strings.Contains(r, `"args":`+args) {
			t.Errorf("%s: %s", tool, r)
		}
	}
	// HTML-ish characters must not be escaped.
	if r := m.Reply([]Message{{Role: "system", Content: "TOOLS: a<b"}, {Role: "user", Content: "x"}}); !strings.Contains(r, `"tool":"a<b"`) {
		t.Errorf("escaped: %s", r)
	}
	// No TOOLS line → immediate final.
	if r := m.Reply([]Message{{Role: "user", Content: "hi"}}); r != `{"thought":"done","final":"Finished: used "}` {
		t.Errorf("no tools: %s", r)
	}
}

func TestMockMeetingAndSummarize(t *testing.T) {
	m := Mock{}
	r, _ := m.Chat(context.Background(), ChatRequest{Messages: []Message{sys("write_file"), {Role: "user", Content: "MEETING: plan the API"}}})
	if r.Content != MeetingReply {
		t.Fatalf("meeting: %q", r.Content)
	}
	long := strings.Repeat("ab", 150)
	r, _ = m.Chat(context.Background(), ChatRequest{Messages: []Message{{Role: "user", Content: "SUMMARIZE: " + long}}})
	if r.Content != "Summary: "+long[:200] {
		t.Fatalf("summary: %q", r.Content)
	}
	// Tokens: chars/4 rounded up, min 1.
	r, _ = m.Chat(context.Background(), ChatRequest{Messages: []Message{{Role: "user", Content: "MEETING:x"}}})
	if r.TokensIn != 3 || r.TokensOut != EstimateTokens(len(MeetingReply)) {
		t.Fatalf("tokens %d %d", r.TokensIn, r.TokensOut)
	}
	if EstimateTokens(0) != 1 || EstimateTokens(4) != 1 || EstimateTokens(5) != 2 {
		t.Fatal("EstimateTokens")
	}
	// Unicode counts code points (Python len), not bytes.
	if Runes("தமிழ்") != 5 {
		t.Fatal("rune count")
	}
}

func cos(a, b []float64) float64 {
	var s float64
	for i := range a {
		s += a[i] * b[i]
	}
	return s
}

func TestHashEmbed(t *testing.T) {
	a := HashEmbed("add two numbers")
	if len(a) != EmbedDim {
		t.Fatalf("dim %d", len(a))
	}
	if !equal(a, HashEmbed("Add, TWO numbers!")) {
		t.Fatal("not deterministic / case+punct insensitive")
	}
	var n float64
	for _, x := range a {
		n += x * x
	}
	if math.Abs(n-1) > 1e-12 {
		t.Fatalf("norm %v", n)
	}
	rel := cos(a, HashEmbed("add two integers"))
	unrel := cos(a, HashEmbed("the weather is sunny today"))
	if !(rel > unrel) || rel < 0.3 {
		t.Fatalf("related %v unrelated %v", rel, unrel)
	}
	e := HashEmbed("  ,,, ")
	if e[0] != 1 || cos(e, e) != 1 {
		t.Fatal("empty text must be e0")
	}
	if got := Tokenize("Hello, World-2 தமிழ்!"); strings.Join(got, "|") != "hello|world|2|தமிழ்" {
		t.Fatalf("tokenize %q", got)
	}
	if got := Features("a b c"); strings.Join(got, "|") != "a|b|c|a b|b c" {
		t.Fatalf("features %q", got)
	}
}

func equal(a, b []float64) bool {
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return len(a) == len(b)
}

func testRegistry(t *testing.T, srvURL string) Registry {
	return NewRegistry(Config{OllamaURL: srvURL, OpenAIURL: srvURL + "/v1", ChatTimeout: 2 * time.Second, EmbedTimeout: 2 * time.Second})
}

func TestOllamaAdapter(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req map[string]any
		json.Unmarshal(body, &req)
		switch r.URL.Path {
		case "/api/chat":
			if req["stream"] != false || req["model"] != "qwen3.5:9b" {
				t.Errorf("bad chat req %s", body)
			}
			if opt, _ := req["options"].(map[string]any); opt["num_predict"] != float64(64) {
				t.Errorf("num_predict missing: %s", body)
			}
			io.WriteString(w, `{"message":{"role":"assistant","content":"<think>hmm</think>\n{\"thought\":\"x\",\"final\":\"ok\"}"},"prompt_eval_count":11,"eval_count":7,"done":true}`)
		case "/api/embed":
			io.WriteString(w, `{"embeddings":[[0.1,0.2],[0.3,0.4]]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	p := testRegistry(t, srv.URL)["ollama"]
	r, err := p.Chat(context.Background(), ChatRequest{Model: "qwen3.5:9b", MaxTokens: 64, Messages: []Message{{Role: "user", Content: "hi"}}})
	if err != nil {
		t.Fatal(err)
	}
	if r.Content != `{"thought":"x","final":"ok"}` || r.TokensIn != 11 || r.TokensOut != 7 {
		t.Fatalf("%+v", r)
	}
	v, err := p.Embed(context.Background(), EmbedRequest{Model: "nomic-embed-text", Input: []string{"a", "b"}})
	if err != nil || len(v) != 2 || v[1][1] != 0.4 {
		t.Fatalf("embed %v %v", v, err)
	}
}

func TestOpenAIAdapter(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-test-KEY" {
			w.WriteHeader(401)
			io.WriteString(w, `{"error":{"message":"Incorrect API key provided: `+strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")+`"}}`)
			return
		}
		switch r.URL.Path {
		case "/v1/chat/completions":
			var req map[string]any
			json.NewDecoder(r.Body).Decode(&req)
			if req["max_tokens"] != float64(100) || req["model"] != "gpt-4o-mini" {
				t.Errorf("bad req %v", req)
			}
			io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"hello"}}],"usage":{"prompt_tokens":9,"completion_tokens":2}}`)
		case "/v1/embeddings":
			io.WriteString(w, `{"data":[{"index":1,"embedding":[2,2]},{"index":0,"embedding":[1,1]}]}`)
		}
	}))
	defer srv.Close()
	p := testRegistry(t, srv.URL)["openai"]
	r, err := p.Chat(context.Background(), ChatRequest{Model: "gpt-4o-mini", APIKey: "sk-test-KEY", MaxTokens: 100, Messages: []Message{{Role: "user", Content: "hi"}}})
	if err != nil || r.Content != "hello" || r.TokensIn != 9 || r.TokensOut != 2 {
		t.Fatalf("%+v %v", r, err)
	}
	v, err := p.Embed(context.Background(), EmbedRequest{Model: "e", APIKey: "sk-test-KEY", Input: []string{"a", "b"}})
	if err != nil || v[0][0] != 1 || v[1][0] != 2 {
		t.Fatalf("embed order %v %v", v, err)
	}
	// Wrong key: 4xx, not retryable, key redacted from detail.
	_, err = p.Chat(context.Background(), ChatRequest{Model: "gpt-4o-mini", APIKey: "sk-WRONG-999", Messages: []Message{{Role: "user", Content: "hi"}}})
	if err == nil || IsRetryable(err) || strings.Contains(err.Error(), "sk-WRONG-999") || !strings.Contains(err.Error(), "401") {
		t.Fatalf("err = %v", err)
	}
	// Base URL override.
	r, err = p.Chat(context.Background(), ChatRequest{Model: "gpt-4o-mini", BaseURL: srv.URL + "/v1/", APIKey: "sk-test-KEY", MaxTokens: 100, Messages: []Message{{Role: "user", Content: "hi"}}})
	if err != nil || r.Content != "hello" {
		t.Fatalf("override: %v", err)
	}
}

func TestUpstreamErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow/api/chat" {
			time.Sleep(1500 * time.Millisecond)
		}
		w.WriteHeader(503)
		io.WriteString(w, "overloaded")
	}))
	defer srv.Close()
	reg := NewRegistry(Config{OllamaURL: srv.URL, ChatTimeout: 500 * time.Millisecond})
	_, err := reg["ollama"].Chat(context.Background(), ChatRequest{Model: "m", Messages: []Message{{Role: "user", Content: "x"}}})
	if !IsRetryable(err) || !strings.Contains(err.Error(), "503") {
		t.Fatalf("5xx: %v", err)
	}
	_, err = reg["ollama"].Chat(context.Background(), ChatRequest{Model: "m", BaseURL: srv.URL + "/slow", Messages: []Message{{Role: "user", Content: "x"}}})
	if !IsRetryable(err) || !strings.Contains(err.Error(), "timeout") {
		t.Fatalf("timeout: %v", err)
	}
	_, err = reg["ollama"].Chat(context.Background(), ChatRequest{Model: "m", BaseURL: "http://user:pw@127.0.0.1:1", Messages: []Message{{Role: "user", Content: "x"}}})
	if !IsRetryable(err) || strings.Contains(err.Error(), "pw") || strings.Contains(err.Error(), "127.0.0.1:1/") {
		t.Fatalf("network: %v", err)
	}
	if ValidateBaseURL("file:///etc/passwd") == nil || ValidateBaseURL("http://127.0.0.1:11434") != nil {
		t.Fatal("ValidateBaseURL")
	}
}

// TestHashEmbedPinned pins the vectors documented in README.md; the Python
// in-process mock must produce exactly these.
func TestHashEmbedPinned(t *testing.T) {
	pinned := map[string]map[int]float64{
		"add two numbers": {340: -0.4472135954999579, 470: -0.4472135954999579, 521: 0.4472135954999579, 699: -0.4472135954999579, 713: -0.4472135954999579},
		"hello":           {267: -1},
		"":                {0: 1},
		"தமிழ் hello":     {267: -0.5773502691896258, 580: -0.5773502691896258, 748: -0.5773502691896258},
	}
	for s, nz := range pinned {
		v := HashEmbed(s)
		for i, x := range v {
			if x != nz[i] {
				t.Fatalf("%q[%d] = %v want %v", s, i, x, nz[i])
			}
		}
	}
	if _, _, h := FeatureSlot("hello"); h != 11831194018420276491 {
		t.Fatalf("fnv1a64(hello) = %d", h)
	}
}
