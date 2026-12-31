// Package providers holds the upstream LLM adapters: ollama, openai
// (OpenAI-compatible) and mock (deterministic, no network).
package providers

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

// Message is one chat message.
type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// ChatRequest is what an adapter needs for one call.
type ChatRequest struct {
	Model     string
	BaseURL   string
	APIKey    string // never logged, never stored
	Messages  []Message
	MaxTokens int
}

// ChatResult is an adapter's answer. Tokens are 0 when the provider did not
// report usage; the caller then estimates chars/4.
type ChatResult struct {
	Content   string
	TokensIn  int
	TokensOut int
}

// EmbedRequest is one embed call.
type EmbedRequest struct {
	Model   string
	BaseURL string
	APIKey  string
	Input   []string
}

// Provider is an upstream adapter.
type Provider interface {
	Chat(ctx context.Context, r ChatRequest) (ChatResult, error)
	Embed(ctx context.Context, r EmbedRequest) ([][]float64, error)
}

// UpstreamError describes a failed upstream call. Detail never contains the
// api_key or the request URL.
type UpstreamError struct {
	Status    int  // HTTP status from upstream, 0 for network errors
	Retryable bool // network error, timeout, 5xx or 429 → fallback may be tried
	Detail    string
}

func (e *UpstreamError) Error() string { return e.Detail }

// IsRetryable reports whether err should trigger the fallback provider.
func IsRetryable(err error) bool {
	var ue *UpstreamError
	if errors.As(err, &ue) {
		return ue.Retryable
	}
	return false
}

// Config configures the registry.
type Config struct {
	OllamaURL    string
	OpenAIURL    string
	GeminiURL    string
	GeminiAPIKey string        // server-wide key, used only for the default Gemini URL
	ChatTimeout  time.Duration // per upstream chat call (default 120 s)
	EmbedTimeout time.Duration // per upstream embed call (default 60 s)
	Transport    http.RoundTripper
}

// Registry maps provider names to adapters.
type Registry map[string]Provider

// GeminiDefaultURL is Google's OpenAI-compatible endpoint.
const GeminiDefaultURL = "https://generativelanguage.googleapis.com/v1beta/openai"

// NewRegistry builds the providers.
func NewRegistry(c Config) Registry {
	if c.ChatTimeout == 0 {
		c.ChatTimeout = 120 * time.Second
	}
	if c.EmbedTimeout == 0 {
		c.EmbedTimeout = 60 * time.Second
	}
	if c.OllamaURL == "" {
		c.OllamaURL = "http://127.0.0.1:11434"
	}
	if c.OpenAIURL == "" {
		c.OpenAIURL = "https://api.openai.com/v1"
	}
	if c.GeminiURL == "" {
		c.GeminiURL = GeminiDefaultURL
	}
	tr := c.Transport
	if tr == nil {
		tr = &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			DialContext:           (&net.Dialer{Timeout: 10 * time.Second}).DialContext,
			TLSHandshakeTimeout:   10 * time.Second,
			ResponseHeaderTimeout: c.ChatTimeout,
			MaxIdleConnsPerHost:   16,
			IdleConnTimeout:       90 * time.Second,
		}
	}
	hc := &http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	base := httpBase{client: hc, chatTimeout: c.ChatTimeout, embedTimeout: c.EmbedTimeout}
	return Registry{
		"ollama": &Ollama{httpBase: base, DefaultURL: c.OllamaURL},
		"openai": &OpenAI{httpBase: base, DefaultURL: c.OpenAIURL},
		"gemini": &OpenAI{httpBase: base, DefaultURL: c.GeminiURL, DefaultKey: c.GeminiAPIKey, Effort: "low"},
		"mock":   Mock{},
	}
}

// Runes counts characters the way Python's len() does (code points).
func Runes(s string) int { return utf8.RuneCountInString(s) }

// EstimateTokens is chars/4 rounded up, minimum 1.
func EstimateTokens(chars int) int {
	t := (chars + 3) / 4
	if t < 1 {
		t = 1
	}
	return t
}

// PromptChars sums the code points of all message contents.
func PromptChars(msgs []Message) int {
	n := 0
	for _, m := range msgs {
		n += Runes(m.Content)
	}
	return n
}

// ValidateBaseURL accepts only absolute http(s) URLs.
func ValidateBaseURL(s string) error {
	if s == "" {
		return nil
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("base_url must be an absolute http(s) URL")
	}
	return nil
}

func pick(override, def string) string {
	if override != "" {
		return strings.TrimRight(override, "/")
	}
	return strings.TrimRight(def, "/")
}

// Redact removes secret from s (used on upstream error text).
func Redact(s, secret string) string {
	if secret == "" {
		return s
	}
	return strings.ReplaceAll(s, secret, "[redacted]")
}
