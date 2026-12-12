package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

func replayAnswer(t *testing.T, name string) string {
	t.Helper()
	raw, err := os.ReadFile("../fingerprint/testdata/replay/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

type sentRequest struct {
	Model, BodyModel, UserAgent, Session string
	Body                                 map[string]any
}

// patrolHost serves host.auth.list with the given credentials and answers every request with answer(auth).
func patrolHost(t *testing.T, files string, answer func(authID string) string) *[]sentRequest {
	t.Helper()
	var mu sync.Mutex
	sent := &[]sentRequest{}
	hostCall = streamHost(func(method string, payload any) (json.RawMessage, error) {
		switch method {
		case "host.auth.list":
			return json.RawMessage(files), nil
		case "host.model.execute_stream":
			p := payload.(map[string]any)
			body, _ := sentTurn(payload)
			h := p["headers"].(http.Header)
			mu.Lock()
			*sent = append(*sent, sentRequest{Model: p["model"].(string), BodyModel: body["model"].(string), UserAgent: h.Get("User-Agent"), Session: h.Get("Session_id"), Body: body})
			mu.Unlock()
			return mockModelResponse(answer(p["auth_id"].(string))), nil
		}
		return nil, fmt.Errorf("unexpected %s", method)
	})
	return sent
}

func TestParsePatrolConfig(t *testing.T) {
	c, err := parsePatrolConfig([]byte(`
enabled: true
patrol:
  enabled: true
  idle_interval: 2h
  probe_interval: 4h
  busy_interval: 15m
  daily_budget_usd: 0.5
  price_multiplier: 0.05
  price_multipliers:
    - {match: "probe-s013*", multiplier: 0.21}
  main: ["codex:apikey:f8aa*"]
  probes: ["probe"]
  alert_min_others: 3
  alert_streak: 1
  telegram: {bot_token: "123:abc", chat_id: "42"}
`))
	if err != nil || !c.Enabled || c.IdleInterval != 2*time.Hour || c.ProbeInterval != 4*time.Hour || c.BusyInterval != 15*time.Minute || c.DailyBudgetUSD != 0.5 ||
		c.PriceMultiplier != 0.05 || c.multiplierFor(credential{Prefix: "probe-s013-keyrelay"}) != 0.21 || c.multiplierFor(credential{ID: "x"}) != 0.05 ||
		c.Main[0] != "codex:apikey:f8aa*" || c.telegramToken != "123:abc" || c.TelegramChatID != "42" ||
		c.Model != "gpt-6-astra" || c.Effort != "high" || c.MaxOutputTokens != 6000 || c.AlertMinOthers != 3 || c.AlertStreak != 1 {
		t.Fatalf("config %+v err %v", c, err)
	}
	if raw, _ := json.Marshal(c); strings.Contains(string(raw), "123:abc") {
		t.Fatal("status JSON must not carry the bot token")
	}
	for _, bad := range []string{"patrol: {price_multipliers: [{multiplier: 1}]}", "patrol: {busy_interval: 1m}", "patrol: {attempts: 9}", "patrol: {effort: max2}", "patrol: {daily_budget_usd: -1}", "patrol: {alert_min_others: 4}", "patrol: {alert_streak: 11}", "patrol: ["} {
		if _, err := parsePatrolConfig([]byte(bad)); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
	if c, err := parsePatrolConfig(nil); err != nil || c.Enabled || c.AlertMinOthers != 2 || c.AlertStreak != 2 {
		t.Fatal("no config must leave the patrol off")
	}
}

// Probes look like the workbench's traffic and reach prefixed credentials through "<prefix>/<model>".
func TestProbeShapeVerdictsAndPrefix(t *testing.T) {
	setupTest(t)
	configuredCredentials["codex:apikey:p1"] = credential{ID: "codex:apikey:p1", Provider: "codex", Source: credentialSourceProvider, Name: "sk-p…1", ProviderName: "probe", Prefix: "probe-s109"}
	answer := replayAnswer(t, "official-6a-r1-1.txt")
	sent := patrolHost(t, `{"files":[]}`, func(string) string { return answer })
	if r := fingerprintRunResponse([]byte(`{"credential_ids":["codex:apikey:p1"],"model":"gpt-6-astra"}`)); r.StatusCode != 200 {
		t.Fatalf("run: %s", r.Body)
	}
	tasks.Wait()
	rec := records.Fingerprints["codex:apikey:p1"][0]
	if len(*sent) != 3 {
		t.Fatalf("sent %d requests", len(*sent))
	}
	for _, s := range *sent {
		if s.Model != "probe-s109/gpt-6-astra" || s.BodyModel != s.Model || s.UserAgent != defaultProbeUserAgent || !strings.HasPrefix(s.UserAgent, "pi/") ||
			len(s.Session) != 36 || strings.Contains(s.Session, "probe") ||
			s.Body["prompt_cache_key"] != s.Session || s.Body["store"] != false {
			t.Fatalf("request %+v", s)
		}
	}
	if rec.Style != styleWorkbench || rec.Effort != "high" || rec.Source != "manual" || rec.BankBuiltAt == "" || len(rec.Verdicts) != 3 {
		t.Fatalf("record %+v", rec)
	}
	for _, s := range rec.Samples {
		if s.Verdict == nil || s.Verdict.Kind != "match" || s.Language == "" || s.Prompt == "" || s.Usage.ReasoningTokens != 1 {
			t.Fatalf("sample %+v", s)
		}
	}
}

func TestUsageObserverCountsOnlyRealTraffic(t *testing.T) {
	setupTest(t)
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	patrolNow = func() time.Time { return now }
	t.Cleanup(func() { patrolNow = time.Now; probeWindows = map[string]*probeWindow{} })
	end := openProbeWindow("a")
	for _, r := range []map[string]any{
		{"AuthID": "a", "APIKey": "", "SessionID": "x", "RequestedAt": now},                    // the plugin's own call, no client key
		{"AuthID": "a", "APIKey": "k", "SessionID": "y", "RequestedAt": now},                   // usage on a credential being probed
		{"AuthID": "b", "APIKey": "k", "SessionID": "s", "RequestedAt": now.Add(-time.Minute)}, // real traffic
	} {
		raw, _ := json.Marshal(r)
		handleUsage(raw)
	}
	if _, ok := patrol.LastTraffic["a"]; ok || !patrol.LastTraffic["b"].Equal(now.Add(-time.Minute)) {
		t.Fatalf("traffic %+v", patrol.LastTraffic)
	}
	end()
	// Within the grace period after the round, usage still counts as the probe's; later it is traffic.
	for _, step := range []time.Duration{30 * time.Second, 2 * time.Minute} {
		now = now.Add(step)
		raw, _ := json.Marshal(map[string]any{"AuthID": "a", "APIKey": "k", "SessionID": "z", "RequestedAt": now})
		handleUsage(raw)
	}
	if !patrol.LastTraffic["a"].Equal(now) {
		t.Fatalf("traffic after the probe window: %+v", patrol.LastTraffic)
	}
}

func TestPatrolLanes(t *testing.T) {
	setupTest(t)
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	patrolNow = func() time.Time { return now }
	t.Cleanup(func() { patrolNow = time.Now })
	answer := replayAnswer(t, "official-6a-r1-1.txt")
	runs := map[string]int{}
	var runsMu sync.Mutex
	patrolHost(t, `{"files":[{"id":"main","name":"main","provider":"codex"},{"id":"p1","name":"p1","provider":"codex"},{"id":"other","name":"other","provider":"claude"}]}`, func(id string) string {
		runsMu.Lock()
		runs[id]++
		runsMu.Unlock()
		return answer
	})
	patrolCfg.Main, patrolCfg.Probes, patrolCfg.DailyBudgetUSD = []string{"main"}, []string{"p*"}, 0
	ctx := context.Background()

	// Idle: no traffic, so main and probe credentials each get a round, once per idle interval.
	patrolStep(ctx)
	patrolStep(ctx)
	if runs["main"] != 3 || runs["p1"] != 3 {
		t.Fatalf("idle runs %v", runs)
	}
	// Busy: traffic on main within the window gives main a round per busy interval; the idle lane
	// waits, but probe credentials keep their own schedule whatever the main traffic.
	now = now.Add(patrolCfg.IdleInterval)
	patrol.LastTraffic["main"] = now.Add(-time.Minute)
	patrolStep(ctx)
	patrolStep(ctx)
	if runs["main"] != 6 || runs["p1"] != 6 {
		t.Fatalf("busy runs %v", runs)
	}
	now = now.Add(patrolCfg.BusyInterval)
	patrol.LastTraffic["main"] = now
	patrolStep(ctx)
	if runs["main"] != 9 || runs["p1"] != 6 {
		t.Fatalf("second busy round %v", runs)
	}
	lanes := map[string]int{}
	for _, r := range patrol.Rounds {
		lanes[r.Lane]++
	}
	if len(patrol.Rounds) != 5 || lanes["busy"] != 2 || lanes["idle"] != 1 || lanes["probe"] != 2 || records.Fingerprints["main"][2].Source != "patrol-busy" {
		t.Fatalf("rounds %+v", patrol.Rounds)
	}
}

func TestPatrolBudgetAndAlerts(t *testing.T) {
	setupTest(t)
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	patrolNow = func() time.Time { return now }
	var messages []string
	var msgMu sync.Mutex
	tg := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.URL.Path != "/botT/sendMessage" || r.Form.Get("chat_id") != "C" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		msgMu.Lock()
		messages = append(messages, r.Form.Get("text"))
		msgMu.Unlock()
	}))
	previousURL := telegramBaseURL
	telegramBaseURL = tg.URL
	t.Cleanup(func() { patrolNow = time.Now; telegramBaseURL = previousURL; tg.Close() })
	luna := replayAnswer(t, "official-luna-r1-1.txt")
	patrolHost(t, `{"files":[{"id":"main","name":"main","provider":"codex"}]}`, func(string) string { return luna })
	c := defaultPatrolConfig()
	c.Main, c.telegramToken, c.TelegramChatID = []string{"main"}, "T", "C"
	// mockModelResponse reports 12 input + 3 output tokens: 3 × (12×10 + 3×50) / 1e6 = 0.00081 per round.
	c.DailyBudgetUSD = 0.001
	auth := credential{ID: "main", Name: "main", Provider: "codex"}
	if r, ok := patrolRun(context.Background(), auth, "busy", c); !ok || len(r.Others) != 3 || r.Others[0] != "gpt-6-luna" {
		t.Fatalf("first round %+v", r)
	}
	if _, ok := patrolRun(context.Background(), auth, "busy", c); !ok {
		t.Fatal("second round should start: 0.00081 < 0.001")
	}
	if _, ok := patrolRun(context.Background(), auth, "busy", c); ok {
		t.Fatal("budget exhausted, the third round must not start")
	}
	patrolRun(context.Background(), auth, "busy", c)
	if len(messages) != 2 || !strings.Contains(messages[0], "gpt-6-luna") || !strings.Contains(messages[1], "预算已到顶") {
		t.Fatalf("messages %q", messages)
	}
	// A new day resets the budget; the alert cooldown still holds within 6 hours.
	now = now.Add(20 * time.Hour)
	if _, ok := patrolRun(context.Background(), auth, "busy", c); !ok || len(messages) != 3 {
		t.Fatalf("next day: %d messages", len(messages))
	}
	now = now.Add(time.Hour)
	patrol.SpentUSD = 0
	patrolRun(context.Background(), auth, "busy", c)
	if len(messages) != 3 {
		t.Fatalf("cooldown broken: %q", messages)
	}
	if r := patrolNotifyTestResponse(); r.StatusCode != http.StatusBadGateway {
		t.Fatal("notify-test must fail without a configured token in patrolCfg")
	}
}

func TestPatrolAlertStreakAndBackups(t *testing.T) {
	setupTest(t)
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	patrolNow = func() time.Time { return now }
	var messages []string
	var msgMu sync.Mutex
	tg := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		msgMu.Lock()
		messages = append(messages, r.Form.Get("text"))
		msgMu.Unlock()
	}))
	previousURL := telegramBaseURL
	telegramBaseURL = tg.URL
	t.Cleanup(func() { patrolNow = time.Now; telegramBaseURL = previousURL; tg.Close() })
	luna, real := replayAnswer(t, "official-luna-r1-1.txt"), replayAnswer(t, "official-6a-r1-1.txt")
	var modeMu sync.Mutex
	mode, lunaLeft := map[string]string{}, 0
	patrolHost(t, `{"files":[{"id":"main","name":"main","provider":"codex"},{"id":"p1","name":"p1","provider":"codex"}]}`, func(id string) string {
		modeMu.Lock()
		defer modeMu.Unlock()
		switch mode[id] {
		case "luna":
			return luna
		case "one-luna":
			if lunaLeft > 0 {
				lunaLeft--
				return luna
			}
		}
		return real
	})
	c := defaultPatrolConfig()
	c.Main, c.Probes, c.telegramToken, c.TelegramChatID, c.DailyBudgetUSD = []string{"main"}, []string{"p*"}, "T", "C", 0
	main := credential{ID: "main", Name: "main", Provider: "codex"}
	probe := credential{ID: "p1", Name: "p1", Provider: "codex", Prefix: "probe-x"}
	round := func(auth credential, m string) patrolRound {
		modeMu.Lock()
		mode[auth.ID], lunaLeft = m, 1
		modeMu.Unlock()
		r, ok := patrolRun(context.Background(), auth, "busy", c)
		if !ok {
			t.Fatalf("round on %s did not run", auth.ID)
		}
		now = now.Add(30 * time.Minute)
		return r
	}
	count := func() int { msgMu.Lock(); defer msgMu.Unlock(); return len(messages) }

	round(probe, "real")
	if r := round(main, "one-luna"); len(r.Others) != 1 || patrol.BadStreak["main"] != 0 {
		t.Fatalf("one Luna answer is not a bad round: %+v streak %d", r, patrol.BadStreak["main"])
	}
	round(main, "luna")
	round(main, "real")
	if patrol.BadStreak["main"] != 0 || count() != 0 {
		t.Fatalf("a good round resets the streak: %d, %d messages", patrol.BadStreak["main"], count())
	}
	round(main, "luna")
	if count() != 0 {
		t.Fatal("one bad round must not alert")
	}
	round(main, "luna")
	if count() != 1 || !strings.Contains(messages[0], "连续 2 轮") || !strings.Contains(messages[0], "gpt-6-luna") || !strings.Contains(messages[0], "probe-x：3/3 是 6A") {
		t.Fatalf("second bad round alerts with backups: %q", messages)
	}
	round(main, "luna")
	if count() != 1 {
		t.Fatal("the same bad streak must not alert again within the cooldown")
	}
	round(main, "real")
	round(main, "luna")
	round(main, "luna")
	if count() != 2 {
		t.Fatalf("a new bad streak alerts again even within the cooldown: %q", messages)
	}
	round(probe, "luna")
	round(probe, "luna")
	round(probe, "luna")
	if count() != 2 || patrol.BadStreak["p1"] != 3 {
		t.Fatalf("probe credentials never alert: %q", messages)
	}
}
