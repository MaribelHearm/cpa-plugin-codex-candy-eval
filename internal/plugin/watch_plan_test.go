package plugin

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func testClock(t *testing.T) *time.Time {
	t.Helper()
	now := time.Now().UTC().Truncate(time.Second)
	patrolNow = func() time.Time { return now }
	t.Cleanup(func() {
		patrolNow = time.Now
		observations = nil
		modelTraffic = map[trafficTarget]time.Time{}
		probeWindows = map[string]*probeWindow{}
	})
	return &now
}

func TestCreateWatchWithModel(t *testing.T) {
	setupWatch(t)
	now := testClock(t)
	var r watchChange
	data := `{"revision":0,"action":"create","channel":{"kind":"api","name":"api","base_url":"https://example.com/v1"},"entry":{"enabled":true,"model":"gpt-6-astra","key":"test-secret","multiplier":1,"auto":{"idle":{"enabled":true,"minutes":120},"busy":{"enabled":true,"minutes":15},"window":10,"target":{"auth_id":"seat","model":"alias"}}}}`
	if err := json.Unmarshal([]byte(data), &r); err != nil {
		t.Fatal(err)
	}
	if got := applyWatch(r, nil); got.StatusCode != 400 || len(watch.Channels) != 0 || len(watch.Keys) != 0 {
		t.Fatal("partial create", got.StatusCode)
	}
	creds := []credential{{ID: "seat", Source: credentialSourceFile, Provider: "codex"}}
	// Do not start the real timer in the fake clock test.
	patrolStop = func() {}
	if got := applyWatch(r, creds); got.StatusCode != 0 {
		t.Fatal(string(got.Body))
	}
	watch, watchLoaded = watchFile{}, false
	loadWatchLocked()
	e := watch.Channels[0].Entries[0]
	if !e.AutoSince.Equal(*now) || !hasScheduleLocked() || watch.Keys[e.ID] != "test-secret" || watch.Revision != 1 {
		t.Fatal("plan not saved")
	}
	check := func(want string, due bool) {
		t.Helper()
		mode, _ := e.scheduleLocked(*now)
		if mode != want || e.dueLocked(*now) != due {
			t.Fatal(mode, e.dueLocked(*now))
		}
	}
	*now = now.Add(20 * time.Minute)
	for _, msg := range []string{`{"AuthID":"other","APIKey":"real","Model":"alias"}`, `{"AuthID":"seat","APIKey":"real","Model":"other"}`, `{"AuthID":"seat","Model":"alias"}`, `{"AuthID":"seat","Model":"alias","APIKey":"real","Failed":true}`} {
		handleUsage([]byte(msg))
	}
	check("schedule-idle", false)
	handleUsage([]byte(`{"AuthID":"seat","APIKey":"real","Model":"gpt","Alias":"alias"}`))
	check("schedule-busy", true)
	e.Auto.Busy.Enabled = false
	check("schedule-busy", false)
	e.Auto.Busy.Enabled = true
	*now = now.Add(11 * time.Minute)
	check("schedule-idle", false)
	*now = now.Add(2 * time.Hour)
	check("schedule-idle", true)
	e.Auto.Idle.Enabled = false
	check("schedule-idle", false)
	e.Auto.Busy.Enabled = false
	check("", false)
	if hasScheduleLocked() {
		t.Fatal("manual plan scheduled")
	}
	if (watchEntry{Enabled: true, Every: 1, Next: now.Add(time.Hour)}).dueLocked(*now) {
		t.Fatal("legacy fired early")
	}
	for _, bad := range []string{strings.Replace(data, `"minutes":15`, `"minutes":0`, 1), strings.Replace(data, `"window":10`, `"window":1441`, 1)} {
		var b watchChange
		if json.Unmarshal([]byte(bad), &b) != nil || b.Entry.Auto.validate(&b.Channel, "alias", creds) == nil {
			t.Fatal("accepted invalid plan")
		}
	}
}

func TestScheduledProviderTraffic(t *testing.T) {
	setupWatch(t)
	now := testClock(t)
	target := trafficTarget{"key1", "alias"}
	answer := replayAnswer(t, "official-6a-r1-1.txt")
	sent := patrolHost(t, `{"files":[]}`, func(id string) string {
		if id != "key1" {
			t.Error(id)
		}
		return answer
	})
	a := credential{Source: credentialSourceProvider, Provider: "codex", ID: "key1", Prefix: "test"}
	watch.Channels = []watchChannel{{ID: "c", Kind: "provider", AuthID: "key1", Entries: []watchEntry{{ID: "e", Model: "gpt-6-astra", RequestModel: "alias", Enabled: true, Multiplier: 1, AutoSince: now.Add(-time.Hour), Auto: &watchPlan{Busy: watchLane{true, 15}, Idle: watchLane{true, 180}, Window: 10, Target: target}}}}}
	indexTrafficLocked()
	handleUsage([]byte(`{"AuthID":"key1","APIKey":"real","Model":"alias"}`))
	run := func() error {
		done := make(chan struct{})
		mu.Lock()
		err := startWatchLocked(context.Background(), "c", "e", []credential{a}, true, done)
		mu.Unlock()
		if err == nil {
			<-done
		}
		return err
	}
	if err := run(); err != nil {
		t.Fatal(err)
	}
	r := records.Fingerprints["e"][0]
	if len(*sent) != 3 || (*sent)[0].Model != "test/alias" || r.Source != "schedule-busy" || r.Target == nil || *r.Target != target || patrol.SpentUSD <= 0 {
		t.Fatal("bad scheduled run", r.Source, patrol.SpentUSD)
	}
	if run() == nil {
		t.Fatal("duplicate busy run")
	}
	*now = now.Add(15 * time.Minute)
	if run() == nil {
		t.Fatal("mode change fired twice")
	}
	*now = now.Add(3 * time.Hour)
	if err := run(); err != nil || records.Fingerprints["e"][1].Source != "schedule-idle" {
		t.Fatal("idle run", err)
	}
}

func TestObservationHandoff(t *testing.T) {
	setupWatch(t)
	testClock(t)
	observationHandoff = t.TempDir() + "/window"
	t.Cleanup(func() { observationHandoff = "" })
	target := trafficTarget{"seat", "gpt"}
	watch.Observe = observationConfig{Enabled: true, Targets: []trafficTarget{target}}
	watch.Revision = 3
	modelTraffic[target] = time.Time{}
	at := time.Now().Add(-time.Minute)
	x := observation{trafficTarget: target, At: at, Session: "0000000000000001"}
	y := x
	y.Failed, y.At = true, at.Add(time.Second)
	write := func(revision int, samples ...observation) {
		t.Helper()
		data, err := json.Marshal(map[string]any{"revision": revision, "samples": samples})
		if err != nil || os.WriteFile(observationHandoff, data, 0o600) != nil {
			t.Fatal("write handoff")
		}
	}
	write(2, x)
	takeObservationsLocked()
	other := x
	other.Model = "other"
	write(3, x, other)
	takeObservationsLocked()
	write(3, x, y)
	if err := os.Chtimes(observationHandoff, at, at); err != nil {
		t.Fatal(err)
	}
	takeObservationsLocked()
	if len(observations) != 0 || !modelTraffic[target].IsZero() {
		t.Fatal("accepted mismatched or stale handoff")
	}
	write(3, x, y)
	takeObservationsLocked()
	if _, err := os.Stat(observationHandoff); !os.IsNotExist(err) || len(observations) != 2 || !modelTraffic[target].Equal(at) {
		t.Fatal("expected one-shot transfer and last successful traffic time")
	}
}

func TestObserveUsagePrivacy(t *testing.T) {
	setupWatch(t)
	testClock(t)
	var r watchChange
	if err := json.Unmarshal([]byte(`{"action":"observe","revision":0,"observe":{"enabled":true,"targets":[{"auth_id":"a","model":"gpt"}]}}`), &r); err != nil {
		t.Fatal(err)
	}
	creds := []credential{{ID: "a"}}
	raw := []byte(`{"SessionID":"private-session","APIKey":"secret-client","AuthID":"a","Model":"gpt","TTFT":500000000,"Latency":2500000000,"Detail":{"InputTokens":23000,"CachedTokens":14400,"ReasoningTokens":13,"OutputTokens":60},"Failure":{"Body":"private-body"}}`)
	handleUsage(raw)
	if len(observations) != 0 {
		t.Fatal("observed by default")
	}
	if got := applyWatch(r, creds); got.StatusCode != 0 {
		t.Fatal(string(got.Body))
	}
	watch, watchLoaded = watchFile{}, false
	loadWatchLocked()
	handleUsage([]byte(strings.Replace(string(raw), `"gpt"`, `"other"`, 1)))
	handleUsage([]byte(strings.Replace(string(raw), `"a"`, `"other"`, 1)))
	end := openProbeWindow("a")
	handleUsage(raw)
	end()
	if len(observations) != 0 {
		t.Fatal("observed unrelated or probe")
	}
	handleUsage([]byte(strings.Replace(string(raw), `{`, `{"IsNativeKey":true,`, 1)))
	if len(observations) != 1 {
		t.Fatal("lost concurrent client request")
	}
	probeWindows = map[string]*probeWindow{}
	for i := 0; i < observationLimit+1; i++ {
		handleUsage(raw)
	}
	x := observations[0]
	if len(observations) != observationLimit || x.Cached != 14400 || x.Speed != 30 || x.First != 500 || x.Reasoning != 13 || x.Session == "" || x.Session != observations[1].Session {
		t.Fatal(x)
	}
	data, _ := json.Marshal(watchViewLocked())
	disk, _ := os.ReadFile(watchPath())
	for _, private := range []string{"private-session", "private-body", "secret-client"} {
		if strings.Contains(string(data)+string(disk), private) {
			t.Fatal("leak")
		}
	}
	if strings.Contains(string(disk), x.Session) {
		t.Fatal("sample persisted")
	}
	r.Observe.Enabled = false
	*r.Revision = watch.Revision
	if got := applyWatch(r, creds); got.StatusCode != 0 || len(observations) != 0 {
		t.Fatal("disable")
	}
}
