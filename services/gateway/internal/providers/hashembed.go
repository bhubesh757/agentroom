package providers

import (
	"hash/fnv"
	"math"
)

// EmbedDim is the mock embedding size (matches agent_memory vector(768)).
const EmbedDim = 768

// Tokenize implements the mock embedding tokenizer, defined on UTF-8 bytes so
// that Python can mirror it exactly:
//  1. encode the text as UTF-8;
//  2. lowercase ASCII A-Z only (bytes.lower() in Python);
//  3. a token is a maximal run of bytes in [a-z0-9] or >= 0x80 (so non-ASCII
//     scripts such as Tamil stay inside tokens); every other byte separates.
func Tokenize(s string) []string {
	b := []byte(s)
	var toks []string
	start := -1
	for i := 0; i <= len(b); i++ {
		in := false
		if i < len(b) {
			c := b[i]
			if c >= 'A' && c <= 'Z' {
				c += 'a' - 'A'
				b[i] = c
			}
			in = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c >= 0x80
		}
		if in && start < 0 {
			start = i
		} else if !in && start >= 0 {
			toks = append(toks, string(b[start:i]))
			start = -1
		}
	}
	return toks
}

// Features returns unigrams then bigrams ("w1 w2", one ASCII space).
func Features(s string) []string {
	toks := Tokenize(s)
	f := append([]string{}, toks...)
	for i := 0; i+1 < len(toks); i++ {
		f = append(f, toks[i]+" "+toks[i+1])
	}
	return f
}

// FeatureSlot hashes a feature with FNV-1a 64: index = h mod 768, sign = -1
// if bit 63 of h is set, else +1.
func FeatureSlot(feature string) (idx int, sign float64, h uint64) {
	hf := fnv.New64a()
	hf.Write([]byte(feature))
	h = hf.Sum64()
	idx = int(h % EmbedDim)
	sign = 1.0
	if h>>63 == 1 {
		sign = -1.0
	}
	return idx, sign, h
}

// HashEmbed is the deterministic 768-dim unit vector used by the mock
// provider. Each feature adds sign*1.0 at its index; the vector is then L2
// normalised. If the norm is 0 (no tokens, or features cancel) the result is
// e0 = [1, 0, 0, ...].
func HashEmbed(s string) []float64 {
	v := make([]float64, EmbedDim)
	for _, f := range Features(s) {
		i, sign, _ := FeatureSlot(f)
		v[i] += sign
	}
	var sq float64
	for _, x := range v {
		sq += x * x
	}
	if sq == 0 {
		v[0] = 1
		return v
	}
	n := math.Sqrt(sq)
	for i := range v {
		v[i] /= n
	}
	return v
}
