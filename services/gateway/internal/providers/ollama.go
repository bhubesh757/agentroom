package providers

import (
	"context"
	"regexp"
	"strings"
)

// Ollama calls a local Ollama server (/api/chat, /api/embed).
type Ollama struct {
	httpBase
	DefaultURL string
}

type ollamaChatReq struct {
	Model    string         `json:"model"`
	Messages []Message      `json:"messages"`
	Stream   bool           `json:"stream"`
	Options  map[string]any `json:"options,omitempty"`
}

type ollamaChatResp struct {
	Message struct {
		Content string `json:"content"`
	} `json:"message"`
	PromptEvalCount int `json:"prompt_eval_count"`
	EvalCount       int `json:"eval_count"`
}

var thinkRE = regexp.MustCompile(`(?s)^\s*<think>.*?</think>\s*`)

// Chat implements Provider.
func (o *Ollama) Chat(ctx context.Context, r ChatRequest) (ChatResult, error) {
	body := ollamaChatReq{Model: r.Model, Messages: r.Messages, Stream: false}
	if r.MaxTokens > 0 {
		body.Options = map[string]any{"num_predict": r.MaxTokens}
	}
	var out ollamaChatResp
	if err := o.postJSON(ctx, o.chatTimeout, pick(r.BaseURL, o.DefaultURL)+"/api/chat", r.APIKey, body, &out, maxChatResp); err != nil {
		return ChatResult{}, err
	}
	// Reasoning models (qwen3 etc.) may inline <think>…</think>; core wants only the answer.
	content := strings.TrimSpace(thinkRE.ReplaceAllString(out.Message.Content, ""))
	return ChatResult{Content: content, TokensIn: out.PromptEvalCount, TokensOut: out.EvalCount}, nil
}

// Embed implements Provider.
func (o *Ollama) Embed(ctx context.Context, r EmbedRequest) ([][]float64, error) {
	var out struct {
		Embeddings [][]float64 `json:"embeddings"`
	}
	body := map[string]any{"model": r.Model, "input": r.Input}
	if err := o.postJSON(ctx, o.embedTimeout, pick(r.BaseURL, o.DefaultURL)+"/api/embed", r.APIKey, body, &out, maxEmbedResp); err != nil {
		return nil, err
	}
	return out.Embeddings, nil
}
