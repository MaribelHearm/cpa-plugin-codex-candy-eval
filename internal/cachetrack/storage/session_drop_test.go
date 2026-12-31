package storage_test

import (
	"testing"
	"time"

	"cpa-codex-candy-eval/internal/cachetrack/abi"
	"cpa-codex-candy-eval/internal/cachetrack/storage"
	"cpa-codex-candy-eval/internal/cachetrack/tracker"
)

func TestSessionDropsPerCredential(t *testing.T) {
	dataDir := t.TempDir()
	base := time.Date(2026, 12, 12, 10, 0, 0, 0, time.Local)
	now := base
	store, err := storage.Open(dataDir, abi.PluginConfig{DataDir: dataDir, RetentionDays: 14, MaxDiskMB: 200}, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	add := func(at time.Duration, session, auth string, input, cached int64) {
		t.Helper()
		now = base.Add(at)
		if _, err := store.Append(tracker.Record{
			Timestamp: now, SessionID: session, AuthID: auth, Model: "gpt-6-astra", Provider: "codex",
			Tokens: tracker.NormalizedTokens{EffectiveInput: input, CacheRead: cached, UncachedInput: input - cached, Total: input},
		}); err != nil {
			t.Fatal(err)
		}
	}
	add(0, "s1", "A", 30000, 0)                  // first turn: no predecessor
	add(time.Minute, "s1", "A", 32000, 30000)    // warm and cached: eligible, no drop
	add(2*time.Minute, "s1", "A", 34000, 1000)   // warm, under half cached: drop
	add(3*time.Minute, "s1", "B", 35000, 0)      // predecessor on A: a routing switch, not a drop
	add(10*time.Minute, "s1", "B", 36000, 0)     // 7 minutes after its predecessor: outside the window
	add(11*time.Minute, "s2", "A", 5000, 0)      // first turn of another session
	add(12*time.Minute, "s2", "A", 9000, 0)      // too little context to count
	add(13*time.Minute, "s3", "A", 50000, 0)     // first turn
	add(14*time.Minute, "s3", "A", 52000, 20000) // 38% cached: drop in a second session

	sum := store.Summary(storage.SummaryQuery{Range: "24h"})
	got := map[string]storage.SessionDropStat{}
	for _, d := range sum.SessionDrops {
		got[d.AuthID] = d
	}
	a, b := got["A"], got["B"]
	if a.Eligible != 3 || a.Drops != 2 || a.Sessions != 2 || a.UncachedInput != 33000+32000 || a.AuthSwitches != 0 ||
		!a.LastDropAt.Equal(base.Add(14*time.Minute)) || a.DropRate < 66.6 || a.DropRate > 66.7 {
		t.Fatalf("A = %+v", a)
	}
	if b.Eligible != 0 || b.Drops != 0 || b.AuthSwitches != 1 {
		t.Fatalf("B = %+v", b)
	}
	if sum.SessionDrops[0].AuthID != "A" {
		t.Fatalf("credentials with most drops come first: %+v", sum.SessionDrops)
	}
}
