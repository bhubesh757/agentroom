package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	maxChatResp  = 8 << 20
	maxEmbedResp = 64 << 20
)

type httpBase struct {
	client       *http.Client
	chatTimeout  time.Duration
	embedTimeout time.Duration
}

// postJSON sends body to url and decodes a 2xx JSON response into out.
func (h httpBase) postJSON(ctx context.Context, timeout time.Duration, u, apiKey string, body, out any, limit int64) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	b, err := json.Marshal(body)
	if err != nil {
		return &UpstreamError{Detail: "encode request: " + err.Error()}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(b))
	if err != nil {
		return &UpstreamError{Detail: "bad upstream url"}
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
	resp, err := h.client.Do(req)
	if err != nil {
		return &UpstreamError{Retryable: true, Detail: netDetail(err)}
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return &UpstreamError{Retryable: true, Detail: "read response: " + netDetail(err)}
	}
	if int64(len(data)) > limit {
		return &UpstreamError{Status: resp.StatusCode, Detail: "upstream response too large"}
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		retry := resp.StatusCode >= 500 || resp.StatusCode == http.StatusTooManyRequests
		return &UpstreamError{Status: resp.StatusCode, Retryable: retry,
			Detail: Redact(fmt.Sprintf("upstream HTTP %d: %s", resp.StatusCode, errorText(data)), apiKey)}
	}
	if err := json.Unmarshal(data, out); err != nil {
		return &UpstreamError{Status: resp.StatusCode, Retryable: true, Detail: "upstream returned invalid JSON"}
	}
	return nil
}

// netDetail strips the URL from *url.Error (a base_url may carry credentials).
func netDetail(err error) string {
	var ue *url.Error
	if errors.As(err, &ue) {
		err = ue.Err
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "upstream timeout"
	}
	return "upstream unreachable: " + err.Error()
}

// errorText pulls a short message out of an upstream error body.
func errorText(b []byte) string {
	var v struct {
		Error any `json:"error"`
	}
	s := ""
	if json.Unmarshal(b, &v) == nil && v.Error != nil {
		switch e := v.Error.(type) {
		case string:
			s = e
		case map[string]any:
			if m, ok := e["message"].(string); ok {
				s = m
			}
		}
	}
	if s == "" {
		s = strings.TrimSpace(string(b))
	}
	r := []rune(s)
	if len(r) > 200 {
		s = string(r[:200]) + "..."
	}
	return s
}
