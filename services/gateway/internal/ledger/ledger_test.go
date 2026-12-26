package ledger

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func fixed(l *Ledger, s string) {
	tm, _ := time.Parse(time.RFC3339, s)
	l.Now = func() time.Time { return tm }
}

func TestAccumulateAndReload(t *testing.T) {
	p := filepath.Join(t.TempDir(), "ledger.json")
	l, err := New(p)
	if err != nil {
		t.Fatal(err)
	}
	fixed(l, "2026-12-25T10:00:00Z")
	for i := 0; i < 3; i++ {
		r, _, ok := l.Reserve("org_1", "ag_1", 0.01, 1)
		if !ok {
			t.Fatal("refused")
		}
		if _, err := l.Settle(r, 0.002, 10, 5); err != nil {
			t.Fatal(err)
		}
	}
	r, _, _ := l.Reserve("org_2", "ag_9", 0, 1)
	l.Settle(r, 0.5, 1, 1)

	rows := l.Usage("org_1", "2026-12-25")
	if len(rows) != 1 || rows[0].SpentUSD != 0.006 || rows[0].TokensIn != 30 || rows[0].TokensOut != 15 || rows[0].Calls != 3 {
		t.Fatalf("rows = %+v", rows)
	}
	if _, err := os.Stat(p); err != nil {
		t.Fatal("snapshot missing")
	}
	l2, err := New(p)
	if err != nil {
		t.Fatal(err)
	}
	fixed(l2, "2026-12-25T23:00:00Z")
	if got := l2.Usage("org_1", "2026-12-25"); len(got) != 1 || got[0] != rows[0] {
		t.Fatalf("reload = %+v", got)
	}
	if got := l2.Usage("org_2", "2026-12-25"); len(got) != 1 || got[0].AgentID != "ag_9" {
		t.Fatalf("org_2 reload = %+v", got)
	}
	// Next UTC day starts at zero.
	fixed(l2, "2026-12-26T00:00:01Z")
	if _, spent, ok := l2.Reserve("org_1", "ag_1", 0, 0); !ok || spent != 0 {
		t.Fatalf("new day spent=%v ok=%v", spent, ok)
	}
}

func TestCapReservation(t *testing.T) {
	l, _ := New("")
	fixed(l, "2026-12-25T10:00:00Z")
	r1, _, ok := l.Reserve("t", "a", 0.6, 1.0)
	if !ok {
		t.Fatal("first refused")
	}
	// In-flight reservation counts: 0.6 + 0.6 > 1.0.
	if _, spent, ok := l.Reserve("t", "a", 0.6, 1.0); ok || spent != 0.6 {
		t.Fatalf("second should be refused, spent=%v", spent)
	}
	l.Release(r1)
	l.Release(r1) // idempotent
	if _, _, ok := l.Reserve("t", "a", 1.0, 1.0); !ok {
		t.Fatal("exactly-at-cap should pass (check is spent+estimate > cap)")
	}
	// Cap 0: only free calls pass.
	if _, _, ok := l.Reserve("t", "b", 0, 0); !ok {
		t.Fatal("free call under cap 0 refused")
	}
	if _, _, ok := l.Reserve("t", "b", 0.0000001, 0); ok {
		t.Fatal("paid call under cap 0 accepted")
	}
}

func TestConcurrentReserve(t *testing.T) {
	l, _ := New(filepath.Join(t.TempDir(), "l.json"))
	var wg sync.WaitGroup
	var mu sync.Mutex
	passed := 0
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, _, ok := l.Reserve("t", "a", 0.1, 1.0)
			if ok {
				mu.Lock()
				passed++
				mu.Unlock()
				l.Settle(r, 0.1, 1, 1)
			}
		}()
	}
	wg.Wait()
	if passed != 10 {
		t.Fatalf("passed=%d want 10", passed)
	}
}
