package providers

import (
	"context"
	"sort"
)

// OpenAI calls any OpenAI-compatible API (/chat/completions, /embeddings).
type OpenAI struct {
	httpBase
	DefaultURL string
}

type openaiChatReq struct {
	Model     string    `json:"model"`
	Messages  []Message `json:"messages"`
	MaxTokens int       `json:"max_tokens,omitempty"`
}

type openaiChatResp struct {
	Choices []struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`
	Usage struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
}

// Chat implements Provider.
func (o *OpenAI) Chat(ctx context.Context, r ChatRequest) (ChatResult, error) {
	var out openaiChatResp
	body := openaiChatReq{Model: r.Model, Messages: r.Messages, MaxTokens: r.MaxTokens}
	if err := o.postJSON(ctx, o.chatTimeout, pick(r.BaseURL, o.DefaultURL)+"/chat/completions", r.APIKey, body, &out, maxChatResp); err != nil {
		return ChatResult{}, err
	}
	if len(out.Choices) == 0 {
		return ChatResult{}, &UpstreamError{Status: 200, Retryable: true, Detail: "upstream returned no choices"}
	}
	return ChatResult{Content: out.Choices[0].Message.Content, TokensIn: out.Usage.PromptTokens, TokensOut: out.Usage.CompletionTokens}, nil
}

// Embed implements Provider.
func (o *OpenAI) Embed(ctx context.Context, r EmbedRequest) ([][]float64, error) {
	var out struct {
		Data []struct {
			Index     int       `json:"index"`
			Embedding []float64 `json:"embedding"`
		} `json:"data"`
	}
	body := map[string]any{"model": r.Model, "input": r.Input}
	if err := o.postJSON(ctx, o.embedTimeout, pick(r.BaseURL, o.DefaultURL)+"/embeddings", r.APIKey, body, &out, maxEmbedResp); err != nil {
		return nil, err
	}
	sort.SliceStable(out.Data, func(i, j int) bool { return out.Data[i].Index < out.Data[j].Index })
	vecs := make([][]float64, len(out.Data))
	for i, d := range out.Data {
		vecs[i] = d.Embedding
	}
	return vecs, nil
}
