// Package api implements the gateway's HTTP surface (CONTRACTS §3).
package api

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode"

	"agentroom/gateway/internal/ledger"
	"agentroom/gateway/internal/metrics"
	"agentroom/gateway/internal/prices"
	"agentroom/gateway/internal/providers"
)

const (
	// MaxBody is the request body limit for /v1/*.
	MaxBody = 1 << 20
	// DefaultMaxTokens is used when max_tokens is missing or 0.
	DefaultMaxTokens = 512
	// MaxMaxTokens bounds max_tokens.
	MaxMaxTokens = 131072
	// MaxEmbedInputs bounds the inputs of one /v1/embed call.
	MaxEmbedInputs = 512
)

// Server holds the gateway's dependencies.
type Server struct {
	secretHash [32]byte
	Ledger     *ledger.Ledger
	Prices     prices.Table
	Providers  providers.Registry
	Metrics    *metrics.Metrics
	Log        *slog.Logger
}

// New builds a Server. secret must be non-empty.
func New(secret string, l *ledger.Ledger, p prices.Table, reg providers.Registry, m *metrics.Metrics, log *slog.Logger) (*Server, error) {
	if secret == "" {
		return nil, errors.New("GATEWAY_SECRET is required")
	}
	return &Server{secretHash: sha256.Sum256([]byte(secret)), Ledger: l, Prices: p, Providers: reg, Metrics: m, Log: log}, nil
}

// Handler returns the routed HTTP handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { writeJSON(w, 200, map[string]bool{"ok": true}) })
	mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		s.Metrics.Write(w)
	})
	mux.Handle("POST /v1/chat", s.auth(http.HandlerFunc(s.chat)))
	mux.Handle("POST /v1/embed", s.auth(http.HandlerFunc(s.embed)))
	mux.Handle("GET /v1/usage", s.auth(http.HandlerFunc(s.usage)))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/healthz", "/metrics", "/v1/chat", "/v1/embed", "/v1/usage":
			writeErr(w, http.StatusMethodNotAllowed, "method_not_allowed", "")
		default:
			writeErr(w, http.StatusNotFound, "not_found", "")
		}
	})
	return mux
}

func (s *Server) auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := r.Header.Get("Authorization")
		tok := ""
		if len(h) > 7 && strings.EqualFold(h[:7], "Bearer ") {
			tok = strings.TrimSpace(h[7:])
		}
		got := sha256.Sum256([]byte(tok))
		if tok == "" || subtle.ConstantTimeCompare(got[:], s.secretHash[:]) != 1 {
			writeErr(w, http.StatusUnauthorized, "unauthorized", "")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		code = 500
		b.Reset()
		b.WriteString(`{"error":"internal"}` + "\n")
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	w.Write(b.Bytes())
}

func writeErr(w http.ResponseWriter, code int, kind, detail string) {
	body := map[string]any{"error": kind}
	if detail != "" {
		body["detail"] = detail
	}
	writeJSON(w, code, body)
}

// decode reads a JSON body with the 1 MiB limit. It writes the error itself.
func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, MaxBody)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(v); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeErr(w, http.StatusRequestEntityTooLarge, "too_large", "body over 1 MiB")
			return false
		}
		writeErr(w, 400, "bad_request", "invalid JSON body")
		return false
	}
	return true
}

func validID(name, v string) error {
	if v == "" {
		return fmt.Errorf("%s is required", name)
	}
	if len(v) > 128 {
		return fmt.Errorf("%s too long", name)
	}
	for _, r := range v {
		if unicode.IsControl(r) {
			return fmt.Errorf("%s has control characters", name)
		}
	}
	return nil
}

// ---- /v1/chat ----

type target struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	BaseURL  string `json:"base_url"`
	APIKey   string `json:"api_key"`
}

type chatReq struct {
	TenantID  string              `json:"tenant_id"`
	AgentID   string              `json:"agent_id"`
	Provider  string              `json:"provider"`
	Model     string              `json:"model"`
	BaseURL   string              `json:"base_url"`
	APIKey    string              `json:"api_key"`
	Messages  []providers.Message `json:"messages"`
	MaxTokens *int                `json:"max_tokens"`
	CapUSD    *float64            `json:"cap_usd_per_day"`
	Fallback  *target             `json:"fallback"`
}

type chatResp struct {
	Content       string  `json:"content"`
	Provider      string  `json:"provider"`
	Model         string  `json:"model"`
	TokensIn      int     `json:"tokens_in"`
	TokensOut     int     `json:"tokens_out"`
	CostUSD       float64 `json:"cost_usd"`
	LatencyMs     int64   `json:"latency_ms"`
	SpentTodayUSD float64 `json:"spent_today_usd"`
	UsedFallback  bool    `json:"used_fallback"`
}

type capResp struct {
	Error         string  `json:"error"`
	SpentTodayUSD float64 `json:"spent_today_usd"`
	CapUSD        float64 `json:"cap_usd"`
	EstimateUSD   float64 `json:"estimate_usd"`
}

func (s *Server) validTarget(prefix string, t target) error {
	if _, ok := s.Providers[t.Provider]; !ok {
		return fmt.Errorf("%sprovider must be ollama, openai, gemini or mock", prefix)
	}
	if t.Model == "" || len(t.Model) > 256 {
		return fmt.Errorf("%smodel is required", prefix)
	}
	if err := providers.ValidateBaseURL(t.BaseURL); err != nil {
		return fmt.Errorf("%s%v", prefix, err)
	}
	return nil
}

func (s *Server) validateChat(c *chatReq) error {
	if err := validID("tenant_id", c.TenantID); err != nil {
		return err
	}
	if err := validID("agent_id", c.AgentID); err != nil {
		return err
	}
	if err := s.validTarget("", target{c.Provider, c.Model, c.BaseURL, c.APIKey}); err != nil {
		return err
	}
	if len(c.Messages) == 0 {
		return errors.New("messages must not be empty")
	}
	for _, m := range c.Messages {
		switch m.Role {
		case "system", "user", "assistant":
		default:
			return errors.New("message role must be system, user or assistant")
		}
	}
	if c.MaxTokens == nil || *c.MaxTokens == 0 {
		d := DefaultMaxTokens
		c.MaxTokens = &d
	}
	if *c.MaxTokens < 0 || *c.MaxTokens > MaxMaxTokens {
		return fmt.Errorf("max_tokens must be 1..%d", MaxMaxTokens)
	}
	if c.CapUSD == nil {
		return errors.New("cap_usd_per_day is required (0 = only free models)")
	}
	if *c.CapUSD < 0 || math.IsNaN(*c.CapUSD) || math.IsInf(*c.CapUSD, 0) {
		return errors.New("cap_usd_per_day must be >= 0")
	}
	if c.Fallback != nil {
		if err := s.validTarget("fallback.", *c.Fallback); err != nil {
			return err
		}
	}
	return nil
}

// Estimate is the pre-call cost: ceil(prompt chars/4) * in + max_tokens * out.
func (s *Server) Estimate(provider, model string, msgs []providers.Message, maxTokens int) float64 {
	return s.Prices.Lookup(provider, model).Cost(providers.EstimateTokens(providers.PromptChars(msgs)), maxTokens)
}

type attempt struct {
	t       target
	res     providers.ChatResult
	err     error
	latency time.Duration
}

func (s *Server) call(r *http.Request, c *chatReq, t target) attempt {
	start := time.Now()
	res, err := s.Providers[t.Provider].Chat(r.Context(), providers.ChatRequest{
		Model: t.Model, BaseURL: t.BaseURL, APIKey: t.APIKey, Messages: c.Messages, MaxTokens: *c.MaxTokens,
	})
	lat := time.Since(start)
	status := "ok"
	if err != nil {
		status = "error"
	}
	s.Metrics.Call(t.Provider, status, float64(lat.Microseconds())/1000)
	return attempt{t: t, res: res, err: err, latency: lat}
}

func upstreamStatus(err error) int {
	var ue *providers.UpstreamError
	if errors.As(err, &ue) {
		return ue.Status
	}
	return 0
}

func (s *Server) chat(w http.ResponseWriter, r *http.Request) {
	var c chatReq
	if !decode(w, r, &c) {
		return
	}
	if err := s.validateChat(&c); err != nil {
		writeErr(w, 400, "bad_request", err.Error())
		return
	}
	start := time.Now()
	log := s.Log.With("tenant", c.TenantID, "agent", c.AgentID)
	primary := target{c.Provider, c.Model, c.BaseURL, c.APIKey}

	// 1. Cost cap BEFORE any upstream call.
	est := s.Estimate(primary.Provider, primary.Model, c.Messages, *c.MaxTokens)
	resv, spent, ok := s.Ledger.Reserve(c.TenantID, c.AgentID, est, *c.CapUSD)
	if !ok {
		s.Metrics.CapRefusal()
		log.Info("chat refused", "provider", primary.Provider, "model", primary.Model, "status", 429,
			"spent_today_usd", spent, "cap_usd", *c.CapUSD, "estimate_usd", est)
		writeJSON(w, http.StatusTooManyRequests, capResp{"cost_cap", spent, *c.CapUSD, est})
		return
	}

	// 2. Primary call.
	a := s.call(r, &c, primary)
	used := false
	if a.err != nil {
		s.Ledger.Release(resv)
		log.Warn("upstream failed", "provider", primary.Provider, "model", primary.Model,
			"upstream_status", upstreamStatus(a.err), "latency_ms", a.latency.Milliseconds(), "retryable", providers.IsRetryable(a.err))
		detail := "primary " + primary.Provider + ": " + providers.Redact(a.err.Error(), c.APIKey)
		if c.Fallback == nil || !providers.IsRetryable(a.err) {
			s.writeUpstream(w, log, primary, detail)
			return
		}
		// 3. Fallback, cap-checked on its own price.
		fb := *c.Fallback
		fest := s.Estimate(fb.Provider, fb.Model, c.Messages, *c.MaxTokens)
		resv, spent, ok = s.Ledger.Reserve(c.TenantID, c.AgentID, fest, *c.CapUSD)
		if !ok {
			s.Metrics.CapRefusal()
			s.writeUpstream(w, log, fb, fmt.Sprintf("%s; fallback %s skipped: cost cap (spent %.6f + estimate %.6f > cap %.6f)",
				detail, fb.Provider, spent, fest, *c.CapUSD))
			return
		}
		a = s.call(r, &c, fb)
		if a.err != nil {
			s.Ledger.Release(resv)
			log.Warn("fallback failed", "provider", fb.Provider, "model", fb.Model,
				"upstream_status", upstreamStatus(a.err), "latency_ms", a.latency.Milliseconds())
			s.writeUpstream(w, log, fb, detail+"; fallback "+fb.Provider+": "+providers.Redact(providers.Redact(a.err.Error(), fb.APIKey), c.APIKey))
			return
		}
		used = true
	}

	// 4. Meter actual usage (provider counts when present, else chars/4).
	tin, tout := a.res.TokensIn, a.res.TokensOut
	if tin <= 0 {
		tin = providers.EstimateTokens(providers.PromptChars(c.Messages))
	}
	if tout <= 0 {
		tout = providers.EstimateTokens(providers.Runes(a.res.Content))
	}
	cost := s.Prices.Lookup(a.t.Provider, a.t.Model).Cost(tin, tout)
	spentNow, err := s.Ledger.Settle(resv, cost, tin, tout)
	if err != nil {
		log.Error("ledger snapshot failed", "err", err.Error())
	}
	s.Metrics.Cost(c.TenantID, cost)
	total := time.Since(start).Milliseconds()
	log.Info("chat", "provider", a.t.Provider, "model", a.t.Model, "status", 200, "tokens_in", tin, "tokens_out", tout,
		"cost_usd", cost, "latency_ms", total, "used_fallback", used)
	writeJSON(w, 200, chatResp{
		Content: a.res.Content, Provider: a.t.Provider, Model: a.t.Model, TokensIn: tin, TokensOut: tout,
		CostUSD: cost, LatencyMs: total, SpentTodayUSD: spentNow, UsedFallback: used,
	})
}

func (s *Server) writeUpstream(w http.ResponseWriter, log *slog.Logger, t target, detail string) {
	log.Info("chat failed", "provider", t.Provider, "model", t.Model, "status", 502)
	writeErr(w, http.StatusBadGateway, "upstream", detail)
}

// ---- /v1/embed ----

type embedReq struct {
	TenantID string          `json:"tenant_id"`
	Provider string          `json:"provider"`
	Model    string          `json:"model"`
	Input    json.RawMessage `json:"input"`
	BaseURL  string          `json:"base_url"`
	APIKey   string          `json:"api_key"`
}

func (s *Server) embed(w http.ResponseWriter, r *http.Request) {
	var e embedReq
	if !decode(w, r, &e) {
		return
	}
	p, ok := s.Providers[e.Provider]
	if !ok {
		writeErr(w, 400, "bad_request", "provider must be ollama, openai, gemini or mock")
		return
	}
	if e.Model == "" && e.Provider != "mock" {
		writeErr(w, 400, "bad_request", "model is required")
		return
	}
	if err := providers.ValidateBaseURL(e.BaseURL); err != nil {
		writeErr(w, 400, "bad_request", err.Error())
		return
	}
	var input []string
	if err := json.Unmarshal(e.Input, &input); err != nil {
		var one string
		if json.Unmarshal(e.Input, &one) != nil {
			writeErr(w, 400, "bad_request", "input must be a list of strings")
			return
		}
		input = []string{one}
	}
	if len(input) == 0 || len(input) > MaxEmbedInputs {
		writeErr(w, 400, "bad_request", fmt.Sprintf("input must have 1..%d strings", MaxEmbedInputs))
		return
	}
	start := time.Now()
	vecs, err := p.Embed(r.Context(), providers.EmbedRequest{Model: e.Model, BaseURL: e.BaseURL, APIKey: e.APIKey, Input: input})
	if err == nil {
		err = checkVecs(vecs, len(input))
	}
	lat := time.Since(start).Milliseconds()
	log := s.Log.With("tenant", e.TenantID, "provider", e.Provider, "model", e.Model, "inputs", len(input), "latency_ms", lat)
	if err != nil {
		s.Metrics.Embed(e.Provider, "error")
		log.Warn("embed failed", "status", 502, "upstream_status", upstreamStatus(err))
		writeErr(w, http.StatusBadGateway, "upstream", providers.Redact(err.Error(), e.APIKey))
		return
	}
	s.Metrics.Embed(e.Provider, "ok")
	log.Info("embed", "status", 200, "dim", len(vecs[0]))
	writeJSON(w, 200, map[string]any{"embeddings": vecs, "dim": len(vecs[0])})
}

func checkVecs(v [][]float64, n int) error {
	if len(v) != n {
		return &providers.UpstreamError{Detail: fmt.Sprintf("upstream returned %d embeddings for %d inputs", len(v), n)}
	}
	for _, x := range v {
		if len(x) == 0 || len(x) != len(v[0]) {
			return &providers.UpstreamError{Detail: "upstream returned empty or ragged embeddings"}
		}
	}
	return nil
}

// ---- /v1/usage ----

type usageAgent struct {
	AgentID   string  `json:"agent_id"`
	SpentUSD  float64 `json:"spent_usd"`
	TokensIn  int64   `json:"tokens_in"`
	TokensOut int64   `json:"tokens_out"`
	Calls     int64   `json:"calls"`
}

func (s *Server) usage(w http.ResponseWriter, r *http.Request) {
	tenant := r.URL.Query().Get("tenant_id")
	if err := validID("tenant_id", tenant); err != nil {
		writeErr(w, 400, "bad_request", err.Error())
		return
	}
	day := s.Ledger.Today()
	agents := []usageAgent{}
	for _, row := range s.Ledger.Usage(tenant, day) {
		agents = append(agents, usageAgent{row.AgentID, row.SpentUSD, row.TokensIn, row.TokensOut, row.Calls})
	}
	writeJSON(w, 200, map[string]any{"day": day, "agents": agents})
}
