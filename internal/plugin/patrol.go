package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os"
	"path"
	"slices"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"cpa-codex-candy-eval/internal/fingerprint"
)

// Patrol runs fingerprint rounds on its own. Three lanes:
//   - busy: while a main credential carries real traffic, it is probed every BusyInterval, so the
//     probes share the treatment real requests get at that moment;
//   - idle: when no main credential carries traffic, the main credentials are probed every IdleInterval;
//   - probe: probe credentials (other groups watched as backups) are probed every ProbeInterval
//     whatever the main traffic, so their record has no daytime gap.
//
// It only measures and notifies: it never changes priorities, routing or credentials. Spending is
// estimated from reported usage at the configured prices; an attempt without a usage report counts as
// the full output cap. The real hard stop is each probe key's own quota at the provider.

type patrolConfig struct {
	Enabled         bool          `json:"enabled"`
	Model           string        `json:"model"`
	Effort          string        `json:"effort"`
	IdleInterval    time.Duration `json:"idle_interval"`
	ProbeInterval   time.Duration `json:"probe_interval"`
	BusyInterval    time.Duration `json:"busy_interval"`
	BusyWindow      time.Duration `json:"busy_window"`
	Timeout         time.Duration `json:"timeout"`
	MaxOutputTokens int           `json:"max_output_tokens"`
	Attempts        int           `json:"attempts"`
	DailyBudgetUSD  float64       `json:"daily_budget_usd"`
	InputUSDPerM    float64       `json:"input_usd_per_m"`
	OutputUSDPerM   float64       `json:"output_usd_per_m"`
	// PriceMultiplier scales the list prices to what the channel charges (e.g. 0.05 for a 5% group).
	PriceMultiplier float64 `json:"price_multiplier"`
	// PriceMultipliers override PriceMultiplier per credential; the first matching entry wins.
	PriceMultipliers []priceMultiplier `json:"price_multipliers,omitempty"`
	Main             []string          `json:"main"`
	Probes           []string          `json:"probes"`
	UserAgent        string            `json:"user_agent"`
	AlertCooldown    time.Duration     `json:"alert_cooldown"`
	// A round with at least AlertMinOthers non-6A answers is bad. A main credential alerts after
	// AlertStreak bad rounds in a row; probe credentials never alert, they are listed as backups.
	AlertMinOthers int    `json:"alert_min_others"`
	AlertStreak    int    `json:"alert_streak"`
	TelegramChatID string `json:"telegram_chat_id,omitempty"`
	telegramToken  string
}

func defaultPatrolConfig() patrolConfig {
	return patrolConfig{
		Model: "gpt-6-astra", Effort: "high",
		IdleInterval: 3 * time.Hour, ProbeInterval: 3 * time.Hour, BusyInterval: 30 * time.Minute, BusyWindow: 10 * time.Minute,
		Timeout: 3 * time.Minute, MaxOutputTokens: 6000, Attempts: 2,
		DailyBudgetUSD: 1, InputUSDPerM: 10, OutputUSDPerM: 50, PriceMultiplier: 1,
		UserAgent: defaultProbeUserAgent, AlertCooldown: 6 * time.Hour, AlertMinOthers: 2, AlertStreak: 2,
	}
}

// priceMultiplier sets the price multiplier of the credentials Match selects (ID, name, group or
// prefix; path.Match patterns).
type priceMultiplier struct {
	Match      string  `json:"match" yaml:"match"`
	Multiplier float64 `json:"multiplier" yaml:"multiplier"`
}

// multiplierFor returns the price multiplier of auth.
func (c patrolConfig) multiplierFor(auth credential) float64 {
	for _, p := range c.PriceMultipliers {
		if matchesCredential(auth, []string{p.Match}) {
			return p.Multiplier
		}
	}
	return c.PriceMultiplier
}

// pluginConfigYAML is this plugin's block under plugins.configs in CPA's config.yaml.
type pluginConfigYAML struct {
	Patrol struct {
		Enabled          *bool             `yaml:"enabled"`
		Model            string            `yaml:"model"`
		Effort           string            `yaml:"effort"`
		IdleInterval     string            `yaml:"idle_interval"`
		ProbeInterval    string            `yaml:"probe_interval"`
		BusyInterval     string            `yaml:"busy_interval"`
		BusyWindow       string            `yaml:"busy_window"`
		Timeout          string            `yaml:"timeout"`
		MaxOutputTokens  int               `yaml:"max_output_tokens"`
		Attempts         int               `yaml:"attempts"`
		DailyBudgetUSD   *float64          `yaml:"daily_budget_usd"`
		InputUSDPerM     *float64          `yaml:"input_usd_per_m"`
		OutputUSDPerM    *float64          `yaml:"output_usd_per_m"`
		PriceMultiplier  *float64          `yaml:"price_multiplier"`
		PriceMultipliers []priceMultiplier `yaml:"price_multipliers"`
		Main             []string          `yaml:"main"`
		Probes           []string          `yaml:"probes"`
		UserAgent        string            `yaml:"user_agent"`
		AlertCooldown    string            `yaml:"alert_cooldown"`
		AlertMinOthers   int               `yaml:"alert_min_others"`
		AlertStreak      int               `yaml:"alert_streak"`
		Telegram         struct {
			BotToken string `yaml:"bot_token"`
			ChatID   string `yaml:"chat_id"`
		} `yaml:"telegram"`
	} `yaml:"patrol"`
}

func parsePatrolConfig(raw []byte) (patrolConfig, error) {
	c := defaultPatrolConfig()
	if len(strings.TrimSpace(string(raw))) == 0 {
		return c, nil
	}
	var y pluginConfigYAML
	if err := yaml.Unmarshal(raw, &y); err != nil {
		return c, fmt.Errorf("插件配置无法解析：%w", err)
	}
	p := y.Patrol
	if p.Enabled != nil {
		c.Enabled = *p.Enabled
	}
	if p.Model != "" {
		c.Model = p.Model
	}
	if p.Effort != "" {
		if !validEffort(p.Effort) {
			return c, fmt.Errorf("patrol.effort 无效：%s", p.Effort)
		}
		c.Effort = p.Effort
	}
	for _, d := range []struct {
		raw  string
		into *time.Duration
		min  time.Duration
		name string
	}{
		{p.IdleInterval, &c.IdleInterval, 10 * time.Minute, "idle_interval"},
		{p.ProbeInterval, &c.ProbeInterval, 10 * time.Minute, "probe_interval"},
		{p.BusyInterval, &c.BusyInterval, 5 * time.Minute, "busy_interval"},
		{p.BusyWindow, &c.BusyWindow, time.Minute, "busy_window"},
		{p.Timeout, &c.Timeout, 30 * time.Second, "timeout"},
		{p.AlertCooldown, &c.AlertCooldown, 0, "alert_cooldown"},
	} {
		if d.raw == "" {
			continue
		}
		v, err := time.ParseDuration(d.raw)
		if err != nil || v < d.min {
			return c, fmt.Errorf("patrol.%s 无效（至少 %s）：%s", d.name, d.min, d.raw)
		}
		*d.into = v
	}
	if p.MaxOutputTokens != 0 {
		if p.MaxOutputTokens < 1500 || p.MaxOutputTokens > 32000 {
			return c, errors.New("patrol.max_output_tokens 须在 1500–32000 之间")
		}
		c.MaxOutputTokens = p.MaxOutputTokens
	}
	if p.Attempts != 0 {
		if p.Attempts < 1 || p.Attempts > 3 {
			return c, errors.New("patrol.attempts 须为 1–3")
		}
		c.Attempts = p.Attempts
	}
	for _, f := range []struct {
		v    *float64
		into *float64
		name string
	}{{p.DailyBudgetUSD, &c.DailyBudgetUSD, "daily_budget_usd"}, {p.InputUSDPerM, &c.InputUSDPerM, "input_usd_per_m"}, {p.OutputUSDPerM, &c.OutputUSDPerM, "output_usd_per_m"}, {p.PriceMultiplier, &c.PriceMultiplier, "price_multiplier"}} {
		if f.v == nil {
			continue
		}
		if *f.v < 0 || math.IsNaN(*f.v) || math.IsInf(*f.v, 0) {
			return c, fmt.Errorf("patrol.%s 无效", f.name)
		}
		*f.into = *f.v
	}
	for _, m := range p.PriceMultipliers {
		if strings.TrimSpace(m.Match) == "" || m.Multiplier < 0 || math.IsNaN(m.Multiplier) || math.IsInf(m.Multiplier, 0) {
			return c, errors.New("patrol.price_multipliers 每项须有 match 和非负的 multiplier")
		}
	}
	c.PriceMultipliers = p.PriceMultipliers
	if p.AlertMinOthers != 0 {
		if p.AlertMinOthers < 1 || p.AlertMinOthers > fingerprint.ChallengeCount {
			return c, fmt.Errorf("patrol.alert_min_others 须为 1–%d", fingerprint.ChallengeCount)
		}
		c.AlertMinOthers = p.AlertMinOthers
	}
	if p.AlertStreak != 0 {
		if p.AlertStreak < 1 || p.AlertStreak > 10 {
			return c, errors.New("patrol.alert_streak 须为 1–10")
		}
		c.AlertStreak = p.AlertStreak
	}
	c.Main, c.Probes = p.Main, p.Probes
	if p.UserAgent != "" {
		c.UserAgent = p.UserAgent
	}
	c.telegramToken, c.TelegramChatID = strings.TrimSpace(p.Telegram.BotToken), strings.TrimSpace(p.Telegram.ChatID)
	return c, nil
}

// patrolState is persisted next to the records.
type patrolState struct {
	Day          string               `json:"day"`
	SpentUSD     float64              `json:"spent_usd"`
	BudgetHitDay string               `json:"budget_hit_day,omitempty"`
	LastIdleRun  time.Time            `json:"last_idle_run,omitzero"`
	LastProbeRun time.Time            `json:"last_probe_run,omitzero"`
	LastBusyRun  map[string]time.Time `json:"last_busy_run"`
	LastAlert    map[string]time.Time `json:"last_alert"`
	BadStreak    map[string]int       `json:"bad_streak,omitempty"`
	LastTraffic  map[string]time.Time `json:"last_traffic"`
	Rounds       []patrolRound        `json:"rounds"`
	Configured   []credential         `json:"configured_credentials,omitempty"`
	LastError    string               `json:"last_error,omitempty"`
}

type patrolRound struct {
	Time       time.Time `json:"time"`
	Credential string    `json:"credential"`
	Name       string    `json:"name"`
	Group      string    `json:"group,omitempty"`
	Prefix     string    `json:"prefix,omitempty"`
	Lane       string    `json:"lane"`
	Status     string    `json:"status"`
	Verdicts   []string  `json:"verdicts"`
	Others     []string  `json:"others,omitempty"`
	Reasoning  []int64   `json:"reasoning_tokens"`
	Languages  []string  `json:"languages"`
	CostUSD    float64   `json:"cost_usd"`
	Prediction string    `json:"prediction,omitempty"`
}

const patrolRoundsKept = 200

var (
	patrolPath      = "plugins/" + pluginID + "-patrol.json"
	patrolCfg       = defaultPatrolConfig()
	patrolCfgError  string
	patrol          = patrolState{LastBusyRun: map[string]time.Time{}, LastAlert: map[string]time.Time{}, BadStreak: map[string]int{}, LastTraffic: map[string]time.Time{}}
	patrolLoaded    bool
	patrolStop      context.CancelFunc
	patrolNow       = time.Now
	patrolTick      = 30 * time.Second
	beijing         = time.FixedZone("UTC+8", 8*3600)
	telegramBaseURL = "https://api.telegram.org"
)

func patrolUserAgent() string {
	mu.Lock()
	defer mu.Unlock()
	return patrolCfg.UserAgent
}

func loadPatrolLocked() {
	if patrolLoaded {
		return
	}
	patrolLoaded = true
	raw, err := os.ReadFile(patrolPath)
	if err != nil {
		return
	}
	var s patrolState
	if json.Unmarshal(raw, &s) != nil {
		return
	}
	if s.LastBusyRun == nil {
		s.LastBusyRun = map[string]time.Time{}
	}
	if s.LastAlert == nil {
		s.LastAlert = map[string]time.Time{}
	}
	if s.BadStreak == nil {
		s.BadStreak = map[string]int{}
	}
	if s.LastTraffic == nil {
		s.LastTraffic = map[string]time.Time{}
	}
	patrol = s
	// Config credentials are synced by the page; keep the last sync across restarts so patrol can run
	// before anyone opens it.
	if len(configuredCredentials) == 0 {
		for _, c := range s.Configured {
			configuredCredentials[c.ID] = c
		}
	}
}

func savePatrolLocked() error {
	s := patrol
	s.Configured = make([]credential, 0, len(configuredCredentials))
	for _, c := range configuredCredentials {
		s.Configured = append(s.Configured, c)
	}
	slices.SortFunc(s.Configured, func(a, b credential) int { return strings.Compare(a.ID, b.ID) })
	raw, err := json.MarshalIndent(s, "", " ")
	if err != nil {
		return err
	}
	tmp := patrolPath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, patrolPath); err != nil {
		return err
	}
	patrol.Configured = s.Configured
	return nil
}

// configurePatrol applies the plugin config from plugin.register or plugin.reconfigure.
func configurePatrol(configYAML []byte) {
	c, err := parsePatrolConfig(configYAML)
	mu.Lock()
	loadPatrolLocked()
	if err != nil {
		patrolCfgError = err.Error()
		c.Enabled = false
	} else {
		patrolCfgError = ""
	}
	patrolCfg = c
	loadWatchLocked()
	if patrolStop != nil {
		patrolStop()
		patrolStop = nil
	}
	startPatrolLoopLocked()
	mu.Unlock()
}

func startPatrolLoopLocked() {
	if patrolStop == nil && (patrolCfg.Enabled || hasScheduleLocked()) && runCtx.Err() == nil {
		ctx, cancel := context.WithCancel(runCtx)
		patrolStop = cancel
		tasks.Add(1)
		go func() {
			defer tasks.Done()
			patrolLoop(ctx)
		}()
	}
}

// probeWindows holds, per credential, when its probe rounds ran, so the usage observer can skip the
// usage they cause: probes carry no marker a channel could see. Guarded by mu.
var probeWindows = map[string]*probeWindow{}

type probeWindow struct {
	active      int
	start, last time.Time
}

// probeGrace covers usage records that arrive after a round ends.
const probeGrace = time.Minute

// openProbeWindow marks a probe round on authID as running and returns the function that ends it.
func openProbeWindow(authID string) func() {
	mu.Lock()
	w := probeWindows[authID]
	if w == nil {
		w = &probeWindow{}
		probeWindows[authID] = w
	}
	if w.active == 0 {
		w.start = patrolNow()
	}
	w.active++
	mu.Unlock()
	return func() {
		mu.Lock()
		w.active--
		w.last = patrolNow()
		mu.Unlock()
	}
}

// probeUsageLocked reports whether usage on authID at time at may come from a probe round.
func probeUsageLocked(authID string, at time.Time) bool {
	w := probeWindows[authID]
	if w == nil {
		return false
	}
	if w.active > 0 {
		return !at.Before(w.start.Add(-probeGrace))
	}
	return !at.Before(w.start.Add(-probeGrace)) && !at.After(w.last.Add(probeGrace))
}

// usageRecord holds the fields of CPA's usage record the patrol reads.
type usageRecord struct {
	Model, Alias, Provider string
	AccessProvider         string
	IsNativeKey            bool
	Latency, TTFT          time.Duration
	Detail                 struct {
		InputTokens, OutputTokens, ReasoningTokens         int64
		CachedTokens, CacheReadTokens, CacheCreationTokens int64
	}
	AuthID      string
	SessionID   string
	APIKey      string
	RequestedAt time.Time
	Failed      bool
}

// Host model calls have no authenticated client. Older hosts may omit the access provider, so
// their ambiguous events still use the credential's probe window.
func handleUsage(raw []byte) {
	var r usageRecord
	if json.Unmarshal(raw, &r) != nil || r.AuthID == "" || strings.TrimSpace(r.APIKey) == "" {
		return
	}
	at := r.RequestedAt
	if at.IsZero() || at.After(patrolNow()) {
		at = patrolNow()
	}
	mu.Lock()
	defer mu.Unlock()
	loadPatrolLocked()
	if !r.IsNativeKey && r.AccessProvider == "" && probeUsageLocked(r.AuthID, at) {
		return
	}
	observeLocked(r, at)
	if !r.Failed {
		updateTrafficLocked(r, at)
	}
	if at.After(patrol.LastTraffic[r.AuthID]) {
		patrol.LastTraffic[r.AuthID] = at
	}
}

func matchesCredential(auth credential, patterns []string) bool {
	for _, pattern := range patterns {
		pattern = strings.TrimSpace(pattern)
		for _, value := range []string{auth.ID, auth.Name, auth.ProviderName, auth.Email, auth.Prefix} {
			if value == "" {
				continue
			}
			if matched, _ := path.Match(pattern, value); matched {
				return true
			}
		}
	}
	return false
}

// patrolCredentials returns the enabled main and probe credentials; main wins when both match.
func patrolCredentials(c patrolConfig) (main, probes []credential, err error) {
	auths, err := credentials()
	if err != nil {
		return nil, nil, err
	}
	for _, auth := range auths {
		if auth.Disabled || auth.Provider != "codex" {
			continue
		}
		switch {
		case matchesCredential(auth, c.Main):
			main = append(main, auth)
		case matchesCredential(auth, c.Probes):
			probes = append(probes, auth)
		}
	}
	return main, probes, nil
}

func dayOf(t time.Time) string { return t.In(beijing).Format(time.DateOnly) }

// budgetLeftLocked rolls the day over and reports whether today's estimate is under budget.
func budgetLeftLocked(now time.Time, c patrolConfig) bool {
	if d := dayOf(now); patrol.Day != d {
		patrol.Day, patrol.SpentUSD = d, 0
	}
	if watch.Budget != nil {
		return patrol.SpentUSD < *watch.Budget
	}
	return c.DailyBudgetUSD <= 0 || patrol.SpentUSD < c.DailyBudgetUSD
}

// roundCost estimates a round on a credential priced at multiplier: reported usage at the list
// prices, plus the full output cap for every attempt that reported nothing (the upstream may still
// finish and bill it).
func roundCost(r fingerprintRecord, c patrolConfig, multiplier float64) float64 {
	cost := 0.0
	for _, s := range r.Samples {
		cost += float64(s.Usage.InputTokens)*c.InputUSDPerM/1e6 + float64(s.Usage.OutputTokens)*c.OutputUSDPerM/1e6
		cost += float64(s.Unmetered) * (500*c.InputUSDPerM/1e6 + float64(c.MaxOutputTokens)*c.OutputUSDPerM/1e6)
	}
	return cost * multiplier
}

func patrolLoop(ctx context.Context) {
	ticker := time.NewTicker(patrolTick)
	defer ticker.Stop()
	for {
		mu.Lock()
		enabled := patrolCfg.Enabled
		mu.Unlock()
		if enabled {
			patrolStep(ctx)
		}
		watchStep(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// patrolStep starts whatever rounds are due. Rounds run one after another in this goroutine.
func patrolStep(ctx context.Context) {
	mu.Lock()
	c := patrolCfg
	mu.Unlock()
	main, probes, err := patrolCredentials(c)
	mu.Lock()
	if err != nil {
		patrol.LastError = err.Error()
		mu.Unlock()
		return
	}
	now := patrolNow()
	busy := []credential{}
	for _, auth := range main {
		if now.Sub(patrol.LastTraffic[auth.ID]) <= c.BusyWindow {
			busy = append(busy, auth)
		}
	}
	type job struct {
		auth credential
		lane string
	}
	var due []job
	for _, auth := range busy {
		if now.Sub(patrol.LastBusyRun[auth.ID]) >= c.BusyInterval {
			due = append(due, job{auth, "busy"})
		}
	}
	if len(busy) == 0 && now.Sub(patrol.LastIdleRun) >= c.IdleInterval && len(main) > 0 {
		patrol.LastIdleRun = now
		for _, auth := range main {
			due = append(due, job{auth, "idle"})
		}
	}
	if len(probes) > 0 && now.Sub(patrol.LastProbeRun) >= c.ProbeInterval {
		patrol.LastProbeRun = now
		for _, auth := range probes {
			due = append(due, job{auth, "probe"})
		}
	}
	mu.Unlock()
	for _, j := range due {
		if ctx.Err() != nil {
			return
		}
		patrolRun(ctx, j.auth, j.lane, c)
	}
}

// patrolRun runs one round on auth unless the budget is spent or the credential is busy with a test.
func patrolRun(ctx context.Context, auth credential, lane string, c patrolConfig) (patrolRound, bool) {
	mu.Lock()
	now := patrolNow()
	// A round starts while today's estimate is under budget, so the budget is overshot by at most one round.
	if watch.Budget != nil {
		c.DailyBudgetUSD = *watch.Budget
	}
	if !budgetLeftLocked(now, c) {
		notify := patrol.BudgetHitDay != patrol.Day
		patrol.BudgetHitDay = patrol.Day
		savePatrolLocked()
		spent := patrol.SpentUSD
		mu.Unlock()
		if notify {
			sendTelegram(c, fmt.Sprintf("指纹巡检：今日预算已到顶，暂停到明天\n今日估算花费 $%.3f / 预算 $%.2f", spent, c.DailyBudgetUSD))
		}
		return patrolRound{}, false
	}
	if running[auth.ID] != nil {
		mu.Unlock()
		return patrolRound{}, false
	}
	if lane == "busy" {
		patrol.LastBusyRun[auth.ID] = now
	}
	runCtx2, cancel := context.WithCancel(ctx)
	p := &progress{Test: "fingerprint", Model: c.Model, Total: fingerprint.ChallengeCount, cancel: cancel}
	running[auth.ID] = p
	mu.Unlock()
	defer func() {
		cancel()
		mu.Lock()
		delete(running, auth.ID)
		mu.Unlock()
	}()
	r := runFingerprint(runCtx2, auth, fingerprintOptions{
		Model: c.Model, Style: styleWorkbench, Effort: c.Effort, MaxOutputTokens: c.MaxOutputTokens,
		Timeout: c.Timeout, Attempts: c.Attempts, UserAgent: c.UserAgent, Source: "patrol-" + lane,
	}, p)
	round := patrolRound{Time: r.Time, Credential: auth.ID, Name: auth.Name, Group: auth.ProviderName, Prefix: auth.Prefix, Lane: lane, Status: r.Status,
		Verdicts: r.Verdicts, Others: r.Others, CostUSD: roundCost(r, c, c.multiplierFor(auth))}
	if r.Attribution != nil {
		round.Prediction = r.Attribution.PredictionName
	}
	for _, s := range r.Samples {
		round.Reasoning = append(round.Reasoning, s.Usage.ReasoningTokens)
		round.Languages = append(round.Languages, s.Language)
	}
	mu.Lock()
	budgetLeftLocked(patrolNow(), c)
	patrol.SpentUSD += round.CostUSD
	patrol.Rounds = append(patrol.Rounds, round)
	patrol.Rounds = patrol.Rounds[max(0, len(patrol.Rounds)-patrolRoundsKept):]
	bad := len(round.Others) >= c.AlertMinOthers
	if patrol.BadStreak == nil {
		patrol.BadStreak = map[string]int{}
	}
	if bad {
		patrol.BadStreak[auth.ID]++
	} else {
		delete(patrol.BadStreak, auth.ID)
	}
	streak := patrol.BadStreak[auth.ID]
	// One alert when a bad streak reaches AlertStreak, then a reminder every AlertCooldown while it
	// lasts. A good round ends the streak, so the next one (often after a group switch) alerts again.
	alert := bad && matchesCredential(auth, c.Main) && (streak == c.AlertStreak ||
		streak > c.AlertStreak && patrolNow().Sub(patrol.LastAlert[auth.ID]) >= c.AlertCooldown)
	var backups []patrolRound
	if alert {
		patrol.LastAlert[auth.ID] = patrolNow()
		backups = latestBackupRoundsLocked(c, auth.ID)
	}
	savePatrolLocked()
	mu.Unlock()
	if alert {
		sendTelegram(c, alertText(round, streak, backups))
	}
	return round, true
}

var verdictLabels = map[string]string{"match": "6A", "close": "分不开", "not_model": "不像模型", "invalid": "无效"}

// latestBackupRoundsLocked returns the newest round of each probe credential other than mainID.
func latestBackupRoundsLocked(c patrolConfig, mainID string) []patrolRound {
	seen := map[string]bool{mainID: true}
	var out []patrolRound
	for i := len(patrol.Rounds) - 1; i >= 0; i-- {
		r := patrol.Rounds[i]
		if seen[r.Credential] {
			continue
		}
		seen[r.Credential] = true
		auth := credential{ID: r.Credential, Name: r.Name, ProviderName: r.Group, Prefix: r.Prefix}
		if matchesCredential(auth, c.Probes) && !matchesCredential(auth, c.Main) {
			out = append(out, r)
		}
	}
	slices.SortFunc(out, func(a, b patrolRound) int { return strings.Compare(roundLabel(a), roundLabel(b)) })
	return out
}

func roundLabel(r patrolRound) string {
	if r.Prefix != "" {
		return r.Prefix
	}
	if r.Group != "" {
		return r.Name + "（" + r.Group + "）"
	}
	return r.Name
}

func alertText(r patrolRound, streak int, backups []patrolRound) string {
	parts, other := []string{}, 0
	for _, v := range r.Verdicts {
		if v == "other" {
			name := "其他"
			if other < len(r.Others) {
				name = r.Others[other]
			}
			other++
			parts = append(parts, name)
		} else {
			parts = append(parts, verdictLabels[v])
		}
	}
	lane := map[string]string{"busy": "有流量时", "idle": "空闲定时", "probe": "备选定时"}[r.Lane]
	reasoning := make([]string, len(r.Reasoning))
	for i, n := range r.Reasoning {
		reasoning[i] = fmt.Sprint(n)
	}
	text := fmt.Sprintf("指纹巡检：主力连续 %d 轮大多不是 6A\n凭据：%s\n时段：%s %s\n逐条：%s\n思考 token：%s\n参考库 %s",
		streak, roundLabel(r), lane, r.Time.In(beijing).Format("01-02 15:04"), strings.Join(parts, " · "), strings.Join(reasoning, " / "), fingerprint.BankBuiltAt[:10])
	if len(backups) == 0 {
		return text + "\n备选：还没有巡检记录"
	}
	lines := []string{"备选最近一轮："}
	for _, b := range backups {
		match := 0
		for _, v := range b.Verdicts {
			if v == "match" {
				match++
			}
		}
		lines = append(lines, fmt.Sprintf("%s：%d/%d 是 6A（%s）", roundLabel(b), match, len(b.Verdicts), b.Time.In(beijing).Format("01-02 15:04")))
	}
	return text + "\n" + strings.Join(lines, "\n")
}

func sendTelegram(c patrolConfig, text string) error {
	if c.telegramToken == "" || c.TelegramChatID == "" {
		return errors.New("未配置 Telegram")
	}
	form := url.Values{"chat_id": {c.TelegramChatID}, "text": {text}}
	client := &http.Client{Timeout: 20 * time.Second, Transport: &http.Transport{Proxy: http.ProxyFromEnvironment}}
	resp, err := client.PostForm(telegramBaseURL+"/bot"+c.telegramToken+"/sendMessage", form)
	if err != nil {
		// The error text may contain the request URL, which carries the token.
		return errors.New("Telegram 请求失败")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("Telegram 返回 HTTP %d", resp.StatusCode)
	}
	return nil
}

func patrolStatusResponse() managementResponse {
	mu.Lock()
	loadPatrolLocked()
	c := patrolCfg
	now := patrolNow()
	budgetLeftLocked(now, c)
	if watch.Budget != nil {
		c.DailyBudgetUSD = *watch.Budget
	}
	state := patrol
	state.Configured = nil
	rounds := slices.Clone(state.Rounds)
	defer mu.Unlock()
	busyIDs := []string{}
	for id, at := range state.LastTraffic {
		if now.Sub(at) <= c.BusyWindow {
			busyIDs = append(busyIDs, id)
		}
	}
	slices.Sort(busyIDs)
	return jsonResponse(http.StatusOK, map[string]any{
		"config": c, "config_error": patrolCfgError, "telegram_configured": c.telegramToken != "" && c.TelegramChatID != "",
		"bank_built_at": fingerprint.BankBuiltAt, "day": state.Day, "spent_usd": state.SpentUSD,
		"last_idle_run": state.LastIdleRun, "last_probe_run": state.LastProbeRun, "last_busy_run": state.LastBusyRun, "last_traffic": state.LastTraffic,
		"busy_credentials": busyIDs, "rounds": rounds, "last_error": state.LastError, "bad_streak": state.BadStreak,
	})
}

func patrolNotifyTestResponse() managementResponse {
	mu.Lock()
	c := patrolCfg
	mu.Unlock()
	if err := sendTelegram(c, "指纹巡检：测试推送\n参考库 "+fingerprint.BankBuiltAt[:10]); err != nil {
		return jsonError(http.StatusBadGateway, err.Error())
	}
	return jsonResponse(http.StatusOK, map[string]bool{"sent": true})
}

// patrolRunNowResponse runs one round on the given credentials now, as the idle lane would, within the
// patrol budget. It works with the patrol off, for checking a setup.
func patrolRunNowResponse(body []byte) managementResponse {
	var req struct {
		CredentialIDs []string `json:"credential_ids"`
	}
	if json.Unmarshal(body, &req) != nil || len(req.CredentialIDs) == 0 {
		return jsonError(http.StatusBadRequest, "请指定凭证")
	}
	auths, err := selectedCredentials(req.CredentialIDs, false)
	if err != nil {
		return jsonError(http.StatusBadGateway, err.Error())
	}
	mu.Lock()
	c := patrolCfg
	ctx := runCtx
	mu.Unlock()
	tasks.Add(1)
	go func() {
		defer tasks.Done()
		for _, auth := range auths {
			patrolRun(ctx, auth, "idle", c)
		}
	}()
	return jsonResponse(http.StatusOK, map[string]int{"started": len(auths)})
}
