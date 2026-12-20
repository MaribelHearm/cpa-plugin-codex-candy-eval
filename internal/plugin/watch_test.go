package plugin

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func setupWatch(t *testing.T) {
	setupTest(t)
	watch, watchLoaded, watchError = watchFile{}, false, ""
	loadWatchLocked()
	t.Cleanup(func() { watch, watchLoaded, watchError = watchFile{}, false, "" })
}

func TestWatchPrivate(t *testing.T) {
	setupWatch(t)
	var r watchChange
	rev := uint64(0)
	r.Revision = &rev
	r.Action = "channel"
	r.Channel = watchChannel{Name: "test", BaseURL: "https://example.com/v1", Kind: "api"}
	apply := func(status int) {
		t.Helper()
		if got := applyWatch(r, nil); got.StatusCode != status {
			t.Fatalf("status %d %s", got.StatusCode, got.Body)
		}
		if status == 0 {
			rev++
		}
	}
	apply(0)
	rev--
	apply(409)
	rev++
	r.ChannelID = watch.Channels[0].ID
	r.Action = "entry"
	r.Entry.watchEntry = watchEntry{Model: "gpt-6-astra", Enabled: true, Effort: "high", Multiplier: 1}
	apply(400)
	r.Entry.Key = "secret-placeholder"
	apply(0)
	r.EntryID = watch.Channels[0].Entries[0].ID
	r.Entry.Key = ""
	r.Entry.Name = "edited"
	apply(0)
	r.Action = "channel"
	r.Channel.BaseURL = "https://other.example.com/v1"
	apply(400)
	watch, watchLoaded = watchFile{}, false
	loadWatchLocked()
	info, err := os.Stat(watchPath())
	if err != nil || info.Mode().Perm() != 0600 || watch.Keys[r.EntryID] != "secret-placeholder" {
		t.Fatal("private file")
	}
	data, err := json.Marshal(watchViewLocked())
	if err != nil || strings.Contains(string(data), "secret-placeholder") || !strings.Contains(string(data), `"has_key":true`) {
		t.Fatal("key exposure or missing key")
	}
	records.Fingerprints[r.EntryID] = []fingerprintRecord{{}}
	records.Fingerprints["legacy"] = []fingerprintRecord{{}}
	r.Action = "delete_channel"
	apply(0)
	if len(watch.Keys) != 0 || len(records.Fingerprints[r.EntryID]) != 0 || len(records.Fingerprints["legacy"]) != 1 {
		t.Fatal("bad cleanup")
	}
}

func TestWatchSchedule(t *testing.T) {
	setupWatch(t)
	zero := 0.0
	watch.Budget = &zero
	watch.Channels = []watchChannel{{ID: "c", Kind: "api", BaseURL: "https://example.com/v1", Entries: []watchEntry{{ID: "e", Enabled: true, Every: 1, TG: true, Multiplier: 2}}}}
	watch.Keys["e"] = "test"
	if err := startWatchLocked(context.Background(), "c", "e", nil, true, nil); err == nil || !strings.Contains(err.Error(), "预算") {
		t.Fatal(err)
	}
	r := fingerprintRecord{Samples: []fingerprintSample{{Unmetered: 1}}}
	r.Status = "failed"
	for i := 1; i <= 3; i++ {
		s := finishWatchLocked("c", "e", patrolCfg, r, true)
		if (s != "") != (i == 2) {
			t.Fatal("alert", i)
		}
	}
	if patrol.SpentUSD != 3*roundCost(r, patrolCfg, 2) || patrol.SpentUSD <= 0 {
		t.Fatal(patrol.SpentUSD)
	}
	r.Status = "completed"
	finishWatchLocked("c", "e", patrolCfg, r, false)
	if watch.Channels[0].Entries[0].Streak != 3 {
		t.Fatal("manual affected streak")
	}
	finishWatchLocked("c", "e", patrolCfg, r, true)
	if watch.Channels[0].Entries[0].Streak != 0 {
		t.Fatal("not reset")
	}
}

func TestWatchOAuth(t *testing.T) {
	setupWatch(t)
	auths := []credential{{Source: credentialSourceFile, ID: "seat", Provider: "codex"}}
	answer := replayAnswer(t, "official-6a-r1-1.txt")
	sent := patrolHost(t, `{"files":[]}`, func(id string) string {
		if id != "seat" {
			t.Errorf("wrong auth %s", id)
		}
		return answer
	})
	watch.Channels = []watchChannel{{ID: "c", Kind: "oauth", AuthID: "seat", Entries: []watchEntry{{ID: "e", Model: "gpt-6-astra", RequestModel: "alias", Effort: "high", Enabled: true, Every: 3}}}}
	done := make(chan struct{})
	mu.Lock()
	err := startWatchLocked(runCtx, "c", "e", auths, true, done)
	mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	<-done
	if len(*sent) != 3 || (*sent)[0].Model != "alias" || len(records.Fingerprints["e"]) != 1 || len(records.Fingerprints["seat"]) != 0 || patrol.SpentUSD != 0 || len(running) != 0 || !watch.Channels[0].Entries[0].Next.After(patrolNow().Add(2*time.Hour)) {
		t.Fatal("routing or scheduling mismatch")
	}
	if err := startWatchLocked(runCtx, "c", "e", auths, true, nil); err == nil {
		t.Fatal("duplicate run")
	}
	ctx, cancel := context.WithCancel(runCtx)
	cancel()
	if err := startWatchLocked(ctx, "c", "e", auths, false, nil); err == nil {
		t.Fatal("stopped run")
	}
}
