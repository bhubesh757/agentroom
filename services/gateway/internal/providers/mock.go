package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"strconv"
	"strings"
)

// Mock is the deterministic provider from CONTRACTS §3. No network.
type Mock struct{}

// MeetingReply is the mock's answer to any MEETING: turn.
const MeetingReply = "I'll take my part and report back."

// PlanReply is the mock's answer to any PLAN: turn (a mission plan).
const PlanReply = `{"steps":[{"title":"Design","description":"Write the design notes.","depends_on":[]},` +
	`{"title":"Build","description":"Build it from the design.","depends_on":[1]},` +
	`{"title":"Review","description":"Review the build.","depends_on":[2]}]}`

// Canned holds the mock's tool arguments (raw JSON, key order as written).
var Canned = map[string]string{
	"write_file": `{"path":"hello.py","content":"def add(a, b):\n    return a + b\n"}`,
	"read_file":  `{"path":"hello.py"}`,
	"list_files": `{}`,
	"search":     `{"query":"add"}`,
	"run_tests":  `{}`,
	"send_email": `{"to":"team@example.com","subject":"Status","body":"Task finished."}`,
}

type mockStep struct {
	Thought string          `json:"thought"`
	Tool    string          `json:"tool"`
	Args    json.RawMessage `json:"args"`
}

type mockFinal struct {
	Thought string `json:"thought"`
	Final   string `json:"final"`
}

// ParseTools returns the tool names from the first line starting with
// "TOOLS:" (after trimming the line) in the system messages.
func ParseTools(msgs []Message) []string {
	for _, m := range msgs {
		if m.Role != "system" {
			continue
		}
		for _, line := range strings.Split(m.Content, "\n") {
			line = strings.TrimSpace(line)
			if !strings.HasPrefix(line, "TOOLS:") {
				continue
			}
			tools := []string{}
			for _, t := range strings.Split(line[len("TOOLS:"):], ",") {
				if t = strings.TrimSpace(t); t != "" {
					tools = append(tools, t)
				}
			}
			return tools
		}
	}
	return nil
}

func marshal(v any) string {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	enc.Encode(v)
	return strings.TrimRight(b.String(), "\n")
}

// Reply computes the mock's content for msgs.
func (Mock) Reply(msgs []Message) string {
	last := ""
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].Role == "user" {
			last = msgs[i].Content
			break
		}
	}
	switch {
	case strings.HasPrefix(last, "PLAN:"):
		return PlanReply
	case strings.HasPrefix(last, "MEETING:"):
		return MeetingReply
	case strings.HasPrefix(last, "SUMMARIZE:"):
		rest := []rune(strings.TrimSpace(last[len("SUMMARIZE:"):]))
		if len(rest) > 200 {
			rest = rest[:200]
		}
		return "Summary: " + string(rest)
	}
	tools := ParseTools(msgs)
	k := 0
	for _, m := range msgs {
		if m.Role == "assistant" {
			k++
		}
	}
	if k < len(tools) {
		args, ok := Canned[tools[k]]
		if !ok {
			args = `{}`
		}
		return marshal(mockStep{Thought: "step " + strconv.Itoa(k), Tool: tools[k], Args: json.RawMessage(args)})
	}
	return marshal(mockFinal{Thought: "done", Final: "Finished: used " + strings.Join(tools, ", ")})
}

// Chat implements Provider. Tokens are chars/4 rounded up (min 1).
func (m Mock) Chat(_ context.Context, r ChatRequest) (ChatResult, error) {
	c := m.Reply(r.Messages)
	return ChatResult{Content: c, TokensIn: EstimateTokens(PromptChars(r.Messages)), TokensOut: EstimateTokens(Runes(c))}, nil
}

// Embed implements Provider with HashEmbed.
func (Mock) Embed(_ context.Context, r EmbedRequest) ([][]float64, error) {
	out := make([][]float64, len(r.Input))
	for i, s := range r.Input {
		out[i] = HashEmbed(s)
	}
	return out, nil
}
