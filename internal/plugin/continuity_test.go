package plugin

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func setupObservation(t *testing.T, persist bool) time.Time {
	t.Helper()
	setupWatch(t)
	now := testClock(t)
	t.Cleanup(func() { Quiesce(); journalError = false; dropped = 0 })
	changeObservation(t, persist, "Lab-A-Team")
	return now.Add(-time.Minute)
}

func changeObservation(t *testing.T, persist bool, group string) {
	t.Helper()
	o := observationConfig{Enabled: true, Persist: persist, Targets: []trafficTarget{{"a", "gpt"}}, Groups: map[string]string{"a": group}}
	rev := watch.Revision
	res := applyWatch(watchChange{Action: "observe", Observe: &o, Revision: &rev}, []credential{{ID: "a"}})
	if res.StatusCode != 0 || persist && journal == nil {
		t.Fatal(res.StatusCode, string(res.Body), journalError)
	}
}

func interceptTest(t *testing.T, trace, selection string, n int, meta map[string]any) {
	t.Helper()
	if meta == nil {
		meta = map[string]any{}
	}
	meta["selected_auth_id"], meta["selection_id"] = "a", selection
	var input []string
	for i := range n {
		input = append(input, fmt.Sprintf("private-text-%d", i))
	}
	body, _ := json.Marshal(map[string]any{"input": input, "instructions": "private-prompt"})
	raw, _ := json.Marshal(map[string]any{"Model": "gpt", "RequestID": "client-" + trace, "TraceID": trace, "Metadata": meta, "Body": body})
	for _, method := range []string{"request.intercept_before", "request.intercept_after"} {
		if resp := HandleMethod(method, raw); string(resp) != `{"ok":true,"result":{}}` {
			t.Fatal(string(resp))
		}
	}
}

func sampleUsage(at time.Time, trace string, input, cached int64) usageRecord {
	r := usageRecord{APIKey: "private-client", SessionID: "private-session", AuthID: "a", TraceID: trace, RequestID: "executor-" + trace, Model: "gpt", ReasoningEffort: "high", Provider: "openai", RequestedAt: at, Latency: time.Second, TTFT: 300 * time.Millisecond}
	r.Detail.InputTokens = input
	r.Detail.CacheReadTokens = cached
	r.Detail.CacheCreationTokens = 10
	r.Detail.OutputTokens = 140
	r.Detail.ReasoningTokens = 20
	return r
}

func emitUsage(t *testing.T, r usageRecord) observation {
	t.Helper()
	raw, _ := json.Marshal(r)
	before := len(observations)
	handleUsage(raw)
	if len(observations) != before+1 {
		t.Fatal("missing business row")
	}
	return observations[before]
}

func TestObservationReplay(t *testing.T) {
	start := setupObservation(t, false)
	for i, v := range [][3]int64{{84521, 83388, 0}, {85525, 81949, 0}, {86994, 84513, 2}, {87097, 85517, 2}, {88616, 86986, 2}, {89111, 88613, 1}} {
		trace := fmt.Sprint(i)
		interceptTest(t, trace, "", i+1, nil)
		x := emitUsage(t, sampleUsage(start.Add(time.Duration(2*i)*time.Second), trace, v[0], v[1]))
		if x.Join != "trace" || x.Group != "Lab-A-Team" || x.Lag != int(v[2]) || x.Lag == 2 && x.Delta != 8 || x.Lag == 1 && x.Delta != 3 || x.Write != 10 || x.First != 300 || x.Speed != 200 {
			t.Fatal(i, x)
		}
	}
	if _, err := os.Stat(journalPath()); !os.IsNotExist(err) {
		t.Fatal("implicit persistence")
	}
}

func TestObservationJoins(t *testing.T) {
	start := setupObservation(t, false)
	interceptTest(t, "trace", "a1", 1, nil)
	changeObservation(t, false, "Lab-B-Team")
	interceptTest(t, "trace", "a2", 2, nil)
	r := sampleUsage(start, "trace", 100, 0)
	r.SelectionID = "a1"
	if x := emitUsage(t, r); x.Group != "Lab-A-Team" || x.Join != "selection" {
		t.Fatal(x)
	}
	r.SelectionID = "a2"
	if x := emitUsage(t, r); x.Group != "Lab-B-Team" || x.Boundary != "overlap" {
		t.Fatal(x)
	}
	interceptTest(t, "ambiguous", "", 1, nil)
	interceptTest(t, "ambiguous", "", 1, nil)
	if x := emitUsage(t, sampleUsage(start, "ambiguous", 100, 0)); x.Join != "ambiguous" || x.Group != "" || x.GroupSource != "unknown" {
		t.Fatal(x)
	}
	interceptTest(t, "subcall", "", 1, map[string]any{"source": "plugin_host_model_callback"})
	if len(attempts) != 0 {
		t.Fatal("internal probe or ambiguous retry retained")
	}
	interceptTest(t, "expired", "", 1, nil)
	attempts[0].seen = time.Now().Add(-2 * attemptTTL)
	if x := emitUsage(t, sampleUsage(start, "expired", 100, 0)); x.Join != "none" || x.Group != "" {
		t.Fatal(x)
	}
	interceptTest(t, "req", "", 1, nil)
	r = sampleUsage(start, "req", 100, 0)
	r.TraceID = ""
	r.RequestID = "client-req"
	if x := emitUsage(t, r); x.Join != "request" {
		t.Fatal(x)
	}
}

func TestObservationBreaks(t *testing.T) {
	start := setupObservation(t, false)
	for _, reason := range []string{"fork", "compact", "truncated", "failed", "target", "prompt", "options", "prefix", "overlap", "unmatched", "multiple", "incomplete"} {
		t.Run(reason, func(t *testing.T) {
			clear(chains)
			interceptTest(t, "first", "", 1, nil)
			emitUsage(t, sampleUsage(start, "first", 500, 0))
			r := sampleUsage(start.Add(4*time.Second), "next", 800, 492)
			meta := map[string]any{}
			n := 2
			switch reason {
			case "failed":
				r.Failed = true
				r.Failure.StatusCode = 503
			case "compact":
				meta["is_compaction"] = true
			case "fork":
				meta["is_fork"] = "true"
			case "truncated":
				n = 1025
			case "target":
				r.ReasoningEffort = "low"
			case "prefix":
				n = 1
			case "overlap":
				r.RequestedAt = start
			case "incomplete":
				r.Latency = 0
			case "multiple":
				interceptTest(t, "middle", "", 2, nil)
				emitUsage(t, sampleUsage(start.Add(2*time.Second), "middle", 505, 0))
				n = 3
			}
			if reason != "unmatched" {
				interceptTest(t, "next", "", n, meta)
			}
			if reason == "prompt" {
				attempts[0].tools = "changed"
			}
			if reason == "options" {
				attempts[0].options = "changed"
			}
			if x := emitUsage(t, r); x.Lag != 0 || x.Boundary != reason {
				t.Fatal(x)
			}
		})
	}
}

func TestJournalRestartAndPrivacy(t *testing.T) {
	start := setupObservation(t, true)
	interceptTest(t, "private-trace", "private-selection", 1, nil)
	r := sampleUsage(start, "private-trace", 20000, 10000)
	r.SelectionID = "private-selection"
	x := emitUsage(t, r)
	if len(x.Session) != 24 || x.Session == journal.alias("other", r.SessionID) {
		t.Fatal("session scope")
	}
	Quiesce()
	data, err := os.ReadFile(journalPath())
	if err != nil || bytes.Contains(data, []byte(`"auth_id":"a"`)) || bytes.Contains(data, []byte("private-")) || !bytes.Contains(data, []byte(x.Session)) {
		t.Fatal("missing record or leaked identifiers", err)
	}
	HandleMethod("plugin.register", nil)
	if journal == nil || x.Session != journal.alias(r.APIKey, r.SessionID) {
		t.Fatal("alias changed after restart")
	}
	res := historyResponse(managementRequest{Query: url.Values{"session": {x.Session}}})
	if res.StatusCode != 200 || !bytes.Contains(res.Body, []byte(`"auth_id":"a"`)) || !strings.Contains(string(res.Body), "Lab-A-Team") || strings.Contains(string(res.Body), "private-") {
		t.Fatal(string(res.Body))
	}
}

func TestJournalUnavailableAndFull(t *testing.T) {
	start := setupObservation(t, false)
	dir := filepath.Dir(journalPath())
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("memory-only mode created session directory")
	}
	if err := os.WriteFile(dir, []byte("not a directory"), 0600); err != nil {
		t.Fatal(err)
	}
	rev := watch.Revision
	cfg := watch.Observe
	cfg.Persist = true
	res := applyWatch(watchChange{Action: "observe", Revision: &rev, Observe: &cfg}, []credential{{ID: "a"}})
	if res.StatusCode != 0 || !journalError || journal != nil {
		t.Fatal(res.StatusCode, journalError)
	}
	emitUsage(t, sampleUsage(start, "missing-db", 500, 0))
	if dropped != 1 {
		t.Fatal("missing storage error")
	}
	journal = &observationJournal{queue: make(chan observation, 1)}
	defer func() { journal = nil }()
	enqueueLocked(observation{Session: "s"})
	chains["s"] = chain{}
	enqueueLocked(observation{Session: "s"})
	if _, ok := chains["s"]; ok || dropped != 2 || len(journal.queue) != 1 {
		t.Fatal("queue overflow bridged missing evidence")
	}
}

func TestJournalPagingAndRetention(t *testing.T) {
	start := setupObservation(t, true)
	id := journal.alias("k", "s")
	for i := range pageSize + 3 {
		at := start.Add(time.Duration(i) * time.Millisecond)
		if i == 0 {
			at = start.Add(-31 * 24 * time.Hour)
		}
		if _, err := journal.db.Exec("INSERT INTO events(at,session,data) VALUES (?,?,?)", at.UnixMilli(), id, `{}`); err != nil {
			t.Fatal(err)
		}
	}
	journal.prune(time.Now(), pageSize+1)
	res := historyResponse(managementRequest{Query: url.Values{"session": {id}, "from": {start.Format(time.RFC3339)}}})
	var page struct {
		Samples []observation
		Next    int64
	}
	if json.Unmarshal(res.Body, &page) != nil || len(page.Samples) != pageSize || page.Next != 4 {
		t.Fatal(page.Next, len(page.Samples))
	}
	res = historyResponse(managementRequest{Query: url.Values{"before": {"4"}}})
	if json.Unmarshal(res.Body, &page) != nil || len(page.Samples) != 1 || page.Samples[0].ID != 3 || page.Next != 0 {
		t.Fatal(string(res.Body))
	}
	for _, key := range []string{"before", "session", "until"} {
		if historyResponse(managementRequest{Query: url.Values{key: {"invalid"}}}).StatusCode != 400 {
			t.Fatal(key)
		}
	}
}
