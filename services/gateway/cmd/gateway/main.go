// Command gateway is the AgentRoom LLM gateway: providers, daily cost caps,
// metering and embeddings (CONTRACTS §3). Listens on 127.0.0.1:8402 by default.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"agentroom/gateway/internal/api"
	"agentroom/gateway/internal/ledger"
	"agentroom/gateway/internal/metrics"
	"agentroom/gateway/internal/prices"
	"agentroom/gateway/internal/providers"
)

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	if err := run(log); err != nil {
		log.Error("gateway stopped", "err", err.Error())
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	secret := os.Getenv("GATEWAY_SECRET")
	if secret == "" {
		return errors.New("GATEWAY_SECRET is empty; refusing to start")
	}
	addr := env("GATEWAY_ADDR", "127.0.0.1:8402")
	table, err := prices.Load(os.Getenv("PRICES_PATH"))
	if err != nil {
		return err
	}
	led, err := ledger.New(env("GATEWAY_LEDGER_PATH", "gateway-ledger.json"))
	if err != nil {
		return err
	}
	reg := providers.NewRegistry(providers.Config{
		OllamaURL:    env("OLLAMA_URL", "http://127.0.0.1:11434"),
		OpenAIURL:    env("OPENAI_BASE_URL", "https://api.openai.com/v1"),
		GeminiURL:    env("GEMINI_BASE_URL", ""),
		GeminiAPIKey: os.Getenv("GEMINI_API_KEY"),
	})
	srv, err := api.New(secret, led, table, reg, metrics.New(), log)
	if err != nil {
		return err
	}
	hs := &http.Server{
		Addr:              addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      300 * time.Second, // primary (120 s) + fallback (120 s) + margin
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	errc := make(chan error, 1)
	go func() { errc <- hs.ListenAndServe() }()
	log.Info("gateway listening", "addr", addr)
	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	log.Info("shutting down")
	sctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	err = hs.Shutdown(sctx)
	if serr := led.Save(); serr != nil {
		log.Error("final ledger save failed", "err", serr.Error())
	}
	return err
}
