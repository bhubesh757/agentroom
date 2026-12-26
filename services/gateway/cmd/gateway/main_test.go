package main

import (
	"io"
	"log/slog"
	"strings"
	"testing"
)

func TestRefusesEmptySecret(t *testing.T) {
	t.Setenv("GATEWAY_SECRET", "")
	err := run(slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err == nil || !strings.Contains(err.Error(), "GATEWAY_SECRET") {
		t.Fatalf("err = %v", err)
	}
}
