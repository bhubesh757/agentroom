package providers

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGeminiServerKeyOnlyGoesToTheDefaultURL(t *testing.T) {
	var auth, body, path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		auth, body, path = r.Header.Get("Authorization"), string(b), r.URL.Path
		io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}],"usage":{"prompt_tokens":3,"completion_tokens":1}}`)
	}))
	defer srv.Close()
	g := NewRegistry(Config{GeminiURL: srv.URL + "/v1beta/openai", GeminiAPIKey: "server-key"})["gemini"]
	msgs := []Message{{Role: "user", Content: "hi"}}

	res, err := g.Chat(context.Background(), ChatRequest{Model: "gemini-3.8-flash", Messages: msgs, MaxTokens: 10})
	if err != nil || res.Content != "ok" {
		t.Fatalf("chat: %v %+v", err, res)
	}
	if auth != "Bearer server-key" || path != "/v1beta/openai/chat/completions" || !strings.Contains(body, `"reasoning_effort":"low"`) {
		t.Fatalf("auth=%q path=%q body=%s", auth, path, body)
	}
	// a tenant's own base_url must not receive the server key
	if _, err := g.Chat(context.Background(), ChatRequest{Model: "m", BaseURL: srv.URL, Messages: msgs}); err != nil {
		t.Fatal(err)
	}
	if auth != "" {
		t.Fatalf("server key leaked to a custom base_url: %q", auth)
	}
}
