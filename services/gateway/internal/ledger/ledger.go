// Package ledger meters spend per (tenant, agent, UTC day). It is safe for
// concurrent use. Cost caps are enforced with reservations: Reserve adds the
// pre-call estimate to a pending amount under the lock, so two parallel calls
// cannot both pass a check that only one of them fits under. Settle replaces
// the reservation with the actual cost; Release drops it after a failure.
package ledger

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"agentroom/gateway/internal/prices"
)

// keepDays bounds the snapshot: rows older than this are dropped on save.
const keepDays = 35

type key struct{ Day, Tenant, Agent string }

// Row is one (tenant, agent, day) usage line.
type Row struct {
	Day       string  `json:"day"`
	TenantID  string  `json:"tenant_id"`
	AgentID   string  `json:"agent_id"`
	SpentUSD  float64 `json:"spent_usd"`
	TokensIn  int64   `json:"tokens_in"`
	TokensOut int64   `json:"tokens_out"`
	Calls     int64   `json:"calls"`
}

type snapshot struct {
	Version int   `json:"version"`
	Rows    []Row `json:"rows"`
}

// Ledger is the in-memory usage store with an optional JSON snapshot file.
type Ledger struct {
	mu      sync.Mutex
	rows    map[key]*Row
	pending map[key]float64
	path    string
	saveMu  sync.Mutex
	Now     func() time.Time
}

// Reservation is returned by Reserve and must be Settled or Released.
type Reservation struct {
	k      key
	amount float64
	done   bool
}

// Day returns the UTC day of the reservation (YYYY-MM-DD).
func (r *Reservation) Day() string { return r.k.Day }

// New creates a ledger. If path is non-empty and exists it is loaded.
func New(path string) (*Ledger, error) {
	l := &Ledger{rows: map[key]*Row{}, pending: map[key]float64{}, path: path, Now: time.Now}
	if path == "" {
		return l, nil
	}
	b, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return l, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read ledger: %w", err)
	}
	var s snapshot
	if err := json.Unmarshal(b, &s); err != nil {
		return nil, fmt.Errorf("parse ledger %s: %w", path, err)
	}
	for _, r := range s.Rows {
		r := r
		l.rows[key{r.Day, r.TenantID, r.AgentID}] = &r
	}
	return l, nil
}

// Today returns the current UTC day.
func (l *Ledger) Today() string { return l.Now().UTC().Format("2006-01-02") }

func (l *Ledger) spentLocked(k key) float64 {
	s := l.pending[k]
	if r := l.rows[k]; r != nil {
		s += r.SpentUSD
	}
	return prices.Round(s)
}

// Reserve checks spent+pending+estimate against capUSD for today. If it fits
// (the check is spent+estimate > cap → refuse) the estimate is held as
// pending and a reservation is returned. Otherwise ok is false and spent is
// the current spend (settled + in-flight reservations).
func (l *Ledger) Reserve(tenant, agent string, estimate, capUSD float64) (res *Reservation, spent float64, ok bool) {
	k := key{l.Today(), tenant, agent}
	l.mu.Lock()
	defer l.mu.Unlock()
	spent = l.spentLocked(k)
	if prices.Round(spent+estimate) > capUSD {
		return nil, spent, false
	}
	l.pending[k] += estimate
	return &Reservation{k: k, amount: estimate}, spent, true
}

// Release drops a reservation without recording spend (failed call).
func (l *Ledger) Release(r *Reservation) {
	if r == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.releaseLocked(r)
}

func (l *Ledger) releaseLocked(r *Reservation) {
	if r.done {
		return
	}
	r.done = true
	l.pending[r.k] -= r.amount
	if l.pending[r.k] <= 1e-12 {
		delete(l.pending, r.k)
	}
}

// Settle replaces a reservation with the actual cost and tokens, saves the
// snapshot, and returns the agent's spend today afterwards.
func (l *Ledger) Settle(r *Reservation, cost float64, tokensIn, tokensOut int) (float64, error) {
	l.mu.Lock()
	l.releaseLocked(r)
	row := l.rows[r.k]
	if row == nil {
		row = &Row{Day: r.k.Day, TenantID: r.k.Tenant, AgentID: r.k.Agent}
		l.rows[r.k] = row
	}
	row.SpentUSD = prices.Round(row.SpentUSD + cost)
	row.TokensIn += int64(tokensIn)
	row.TokensOut += int64(tokensOut)
	row.Calls++
	spent := l.spentLocked(r.k)
	l.mu.Unlock()
	return spent, l.Save()
}

// Usage returns the rows for tenant on day, sorted by agent id.
func (l *Ledger) Usage(tenant, day string) []Row {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := []Row{}
	for k, r := range l.rows {
		if k.Tenant == tenant && k.Day == day {
			out = append(out, *r)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].AgentID < out[j].AgentID })
	return out
}

// Save writes the snapshot atomically (temp file + rename). No-op without a path.
func (l *Ledger) Save() error {
	if l.path == "" {
		return nil
	}
	l.saveMu.Lock()
	defer l.saveMu.Unlock()
	cutoff := l.Now().UTC().AddDate(0, 0, -keepDays).Format("2006-01-02")
	l.mu.Lock()
	s := snapshot{Version: 1, Rows: make([]Row, 0, len(l.rows))}
	for k, r := range l.rows {
		if k.Day < cutoff {
			delete(l.rows, k)
			continue
		}
		s.Rows = append(s.Rows, *r)
	}
	l.mu.Unlock()
	sort.Slice(s.Rows, func(i, j int) bool {
		a, b := s.Rows[i], s.Rows[j]
		if a.Day != b.Day {
			return a.Day < b.Day
		}
		if a.TenantID != b.TenantID {
			return a.TenantID < b.TenantID
		}
		return a.AgentID < b.AgentID
	})
	b, err := json.MarshalIndent(s, "", " ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(l.path)
	f, err := os.CreateTemp(dir, ".ledger-*.tmp")
	if err != nil {
		return fmt.Errorf("ledger temp: %w", err)
	}
	tmp := f.Name()
	if _, err := f.Write(b); err != nil {
		f.Close()
		os.Remove(tmp)
		return fmt.Errorf("ledger write: %w", err)
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(tmp)
		return fmt.Errorf("ledger sync: %w", err)
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, l.path); err != nil {
		os.Remove(tmp)
		return fmt.Errorf("ledger rename: %w", err)
	}
	return nil
}
