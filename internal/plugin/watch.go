package plugin

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"

	"cpa-codex-candy-eval/internal/fingerprint"
)

// The private file never goes to the browser or the patrol archive.
type watchFile struct {
	Observe  observationConfig `json:"observe"`
	Revision uint64            `json:"revision"`
	Budget   *float64          `json:"budget,omitempty"`
	Channels []watchChannel    `json:"channels"`
	Keys     map[string]string `json:"keys"`
}
type watchChannel struct {
	ID      string       `json:"id"`
	Name    string       `json:"name"`
	Kind    string       `json:"kind"`
	BaseURL string       `json:"base_url"`
	AuthID  string       `json:"auth_id"`
	Entries []watchEntry `json:"entries"`
}
type watchEntry struct {
	ID           string              `json:"id"`
	Name         string              `json:"name"`
	Model        string              `json:"model"`
	RequestModel string              `json:"request_model"`
	Effort       string              `json:"effort"`
	Every        int                 `json:"every"`
	Auto         *watchPlan          `json:"auto,omitempty"`
	AutoSince    time.Time           `json:"auto_since,omitzero"`
	Mode         string              `json:"mode,omitempty"`
	TG           bool                `json:"tg"`
	Enabled      bool                `json:"enabled"`
	Multiplier   float64             `json:"multiplier"`
	LastRun      time.Time           `json:"last_run,omitzero"`
	Streak       int                 `json:"streak"`
	Next         time.Time           `json:"next_run,omitzero"`
	HasKey       bool                `json:"has_key,omitempty"`
	Running      *progress           `json:"running,omitempty"`
	Fingerprints []fingerprintRecord `json:"fingerprints,omitempty"`
}
type watchChange struct {
	Observe   *observationConfig `json:"observe"`
	Revision  *uint64            `json:"revision"`
	Action    string             `json:"action"`
	ChannelID string             `json:"channel_id"`
	EntryID   string             `json:"entry_id"`
	Budget    *float64           `json:"budget"`
	Channel   watchChannel       `json:"channel"`
	Entry     struct {
		watchEntry
		Key string `json:"key"`
	} `json:"entry"`
}

var watch watchFile
var watchError string
var watchLoaded bool

func watchPath() string { return filepath.Join(filepath.Dir(statePath), pluginID+"-watch.private") }
func loadWatchLocked() {
	if watchLoaded {
		return
	}
	watchLoaded = true
	var w watchFile
	raw, err := os.ReadFile(watchPath())
	if err == nil {
		err = json.Unmarshal(raw, &w)
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		watchError = "独立渠道配置读取失败，已停止写入和定时测试"
		return
	}
	if w.Keys == nil {
		w.Keys = map[string]string{}
	}
	watch = w
	indexTrafficLocked()
	takeObservationsLocked()
}
func storeWatch(w watchFile) error {
	data, err := json.Marshal(w)
	if err != nil {
		return err
	}
	path := watchPath()
	f, err := os.CreateTemp(filepath.Dir(path), ".watch-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}
func watchViewLocked() map[string]any {
	channels := make([]watchChannel, len(watch.Channels))
	copy(channels, watch.Channels)
	for i := range channels {
		c := &channels[i]
		c.Entries = append([]watchEntry{}, c.Entries...)
		for j := range c.Entries {
			e := &c.Entries[j]
			e.Mode, e.Next = e.scheduleLocked(patrolNow())
			e.HasKey = watch.Keys[e.ID] != ""
			e.Running = running[e.ID]
			e.Fingerprints = summaries(records.Fingerprints[e.ID])
		}
	}
	cfg := patrolCfg
	budgetLeftLocked(patrolNow(), cfg)
	budget := cfg.DailyBudgetUSD
	if watch.Budget != nil {
		budget = *watch.Budget
	}
	return map[string]any{"revision": watch.Revision, "budget": budget, "spent": patrol.SpentUSD, "channels": channels, "observe": watch.Observe, "samples": observations, "journal": journalStatusLocked(), "telegram_configured": cfg.telegramToken != "" && cfg.TelegramChatID != "", "error": watchError}
}
func (w *watchFile) find(cid, eid string) (*watchChannel, *watchEntry) {
	for i := range w.Channels {
		c := &w.Channels[i]
		if c.ID != cid {
			continue
		}
		for j := range c.Entries {
			if c.Entries[j].ID == eid {
				return c, &c.Entries[j]
			}
		}
		return c, nil
	}
	return nil, nil
}
func watchAuth(auths []credential, kind, id string) (credential, bool) {
	for _, a := range auths {
		matches := (kind == "oauth" && a.Source == credentialSourceFile) || (kind == "provider" && a.Source == credentialSourceProvider)
		if a.ID == id && matches && a.Provider != "unknown" && a.Provider != "" {
			return a, true
		}
	}
	return credential{}, false
}
func validLabel(s string) bool { return len(s) <= 160 && strings.IndexFunc(s, unicode.IsControl) < 0 }
func (w *watchFile) change(r watchChange, auths []credential) error {
	c, e := w.find(r.ChannelID, r.EntryID)
	if r.Action == "create" && r.ChannelID == "" && r.EntryID == "" {
		r.Action = "channel"
		if err := w.change(r, auths); err != nil {
			return err
		}
		r.Action, r.ChannelID = "entry", w.Channels[len(w.Channels)-1].ID
		return w.change(r, auths)
	}
	if r.Action == "observe" {
		if r.Observe == nil {
			return errors.New("缺少观测设置")
		}
		if err := r.Observe.validate(auths); err != nil {
			return err
		}
		w.Observe = *r.Observe
		return nil
	}
	if r.Action == "budget" {
		if r.Budget == nil || *r.Budget < 0 || *r.Budget > 100000 {
			return errors.New("每日预算须为 0–100000 美元")
		}
		w.Budget = r.Budget
		return nil
	}
	if r.Action == "channel" {
		v := r.Channel
		v.Name = strings.TrimSpace(v.Name)
		v.BaseURL = strings.TrimRight(strings.TrimSpace(v.BaseURL), "/")
		if !validLabel(v.Name) {
			return errors.New("渠道名称过长或含控制字符")
		}
		if r.ChannelID != "" {
			if c == nil {
				return errors.New("找不到渠道")
			}
			if c.Kind != v.Kind || c.BaseURL != v.BaseURL || c.AuthID != v.AuthID {
				return errors.New("更换地址或账号请新建渠道")
			}
			if v.Name == "" {
				return errors.New("请填写渠道名称")
			}
			c.Name = v.Name
			return nil
		}
		if len(w.Channels) >= 100 {
			return errors.New("最多添加 100 个渠道")
		}
		switch v.Kind {
		case "api":
			if v.Name == "" || v.AuthID != "" {
				return errors.New("请填写渠道名称和地址")
			}
			if err := validateDirectBase(v.BaseURL); err != nil {
				return err
			}
		case "oauth", "provider":
			a, ok := watchAuth(auths, v.Kind, v.AuthID)
			if !ok || v.BaseURL != "" {
				return errors.New("请选择对应类型的 CPA 凭据")
			}
			if v.Name == "" {
				v.Name = a.Name
			}
		default:
			return errors.New("未知渠道类型")
		}
		v.ID = "channel-" + uuidV7().String()
		v.Entries = []watchEntry{}
		w.Channels = append(w.Channels, v)
		return nil
	}
	if c == nil {
		return errors.New("找不到渠道")
	}
	if r.Action == "delete_channel" {
		for _, x := range c.Entries {
			if running[x.ID] != nil {
				return errors.New("请先停止渠道内的测试")
			}
			delete(w.Keys, x.ID)
		}
		w.Channels = slices.DeleteFunc(w.Channels, func(x watchChannel) bool { return x.ID == r.ChannelID })
		return nil
	}
	if r.EntryID != "" && e == nil {
		return errors.New("找不到测试条目")
	}
	if e != nil && running[e.ID] != nil {
		return errors.New("请先停止测试")
	}
	if r.Action == "delete_entry" && e != nil {
		delete(w.Keys, e.ID)
		c.Entries = slices.DeleteFunc(c.Entries, func(x watchEntry) bool { return x.ID == r.EntryID })
		return nil
	}
	if r.Action != "entry" {
		return errors.New("未知操作")
	}
	x := r.Entry
	v := watchEntry{Name: strings.TrimSpace(x.Name), Model: strings.TrimSpace(x.Model), RequestModel: strings.TrimSpace(x.RequestModel), Effort: x.Effort, Every: x.Every, Enabled: x.Enabled, TG: x.TG, Multiplier: x.Multiplier}
	if !fingerprint.Known(v.Model) || !validEffort(v.Effort) || !slices.Contains([]int{0, 1, 3, 6, 12, 24}, v.Every) {
		return errors.New("请检查参考模型、推理强度和定时间隔")
	}
	if v.TG && (patrolCfg.telegramToken == "" || patrolCfg.TelegramChatID == "") {
		return errors.New("未配置 Telegram 通知目标")
	}
	if v.RequestModel == "" {
		v.RequestModel = v.Model
	}
	if v.Name == "" {
		v.Name = v.RequestModel
	}
	if !validModelName(v.RequestModel, false) || !validLabel(v.Name) {
		return errors.New("无效的名称或请求模型")
	}
	if x.Auto != nil {
		plan := *x.Auto
		if err := plan.validate(c, v.RequestModel, auths); err != nil {
			return err
		}
		v.Auto, v.Every, v.AutoSince = &plan, 0, patrolNow()
		if e != nil && e.Auto != nil && *e.Auto == plan && e.Enabled == v.Enabled && e.RequestModel == v.RequestModel {
			v.AutoSince = e.AutoSince
		}
	} else if e != nil && e.Auto != nil {
		return errors.New("请刷新面板后编辑闲时和有流量时的设置")
	}
	if e == nil {
		if len(c.Entries) >= 100 {
			return errors.New("一个渠道最多 100 条")
		}
		v.ID = "watch-" + uuidV7().String()
	} else {
		v.ID = e.ID
		v.LastRun = e.LastRun
		if e.Model == v.Model && e.RequestModel == v.RequestModel && e.TG == v.TG && x.Key == "" {
			v.Streak = e.Streak
		}
		if e.Every == v.Every && e.Enabled == v.Enabled {
			v.Next = e.Next
		}
	}
	if c.Kind != "oauth" && (v.Multiplier <= 0 || v.Multiplier > 1000) {
		return errors.New("API 计费倍率须大于 0 且不超过 1000")
	}
	if c.Kind == "api" {
		if x.Key != "" {
			if len(x.Key) > 4096 || strings.IndexFunc(x.Key, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }) >= 0 {
				return errors.New("无效的 API Key")
			}
			w.Keys[v.ID] = x.Key
		}
		if w.Keys[v.ID] == "" {
			return errors.New("请填入 API Key")
		}
	} else {
		if x.Key != "" {
			return errors.New("CPA 凭据无需填写 Key")
		}
		if c.Kind == "oauth" {
			v.Multiplier = 0
		}
	}
	if v.Every > 0 && v.Enabled && v.Next.IsZero() {
		v.Next = patrolNow().Add(time.Duration(v.Every) * time.Hour)
	}
	if e != nil {
		*e = v
	} else {
		c.Entries = append(c.Entries, v)
	}
	return nil
}
func watchResponse(body []byte) managementResponse {
	var r watchChange
	if len(body) > 65536 || json.Unmarshal(body, &r) != nil {
		return jsonError(400, "请求格式错误")
	}
	auths, err := credentials()
	if err != nil {
		return jsonError(502, "无法读取 CPA 凭据")
	}
	if result := applyWatch(r, auths); result.StatusCode != 0 {
		return result
	}
	return stateResponse()
}
func applyWatch(r watchChange, auths []credential) managementResponse {
	mu.Lock()
	defer mu.Unlock()
	loadWatchLocked()
	if watchError != "" {
		return jsonError(500, watchError)
	}
	if r.Revision == nil || *r.Revision != watch.Revision {
		return jsonError(409, "渠道已更新，请刷新后重试")
	}
	if r.Action == "run" {
		if err := startWatchLocked(runCtx, r.ChannelID, r.EntryID, auths, false, nil); err != nil {
			return jsonError(409, err.Error())
		}
		return managementResponse{}
	}
	var next watchFile
	raw, err := json.Marshal(watch)
	if err != nil || json.Unmarshal(raw, &next) != nil {
		return jsonError(500, "无法读取渠道配置")
	}
	if err := next.change(r, auths); err != nil {
		return jsonError(400, err.Error())
	}
	next.Revision++
	if err := storeWatch(next); err != nil {
		return jsonError(500, "保存失败，请检查插件目录权限和剩余空间")
	}
	prev := watch
	watch = next
	if r.Action == "observe" {
		if !watch.Observe.Enabled || prev.Observe.Persist != watch.Observe.Persist {
			attempts = nil
		}
		if prev.Observe.Persist && !watch.Observe.Persist {
			observations = nil
		}
		clear(chains)
		initJournalLocked()
	}
	indexTrafficLocked()
	trimObservationsLocked()
	if r.Action == "delete_channel" || r.Action == "delete_entry" {
		c, _ := prev.find(r.ChannelID, r.EntryID)
		for _, x := range c.Entries {
			if r.Action == "delete_channel" || x.ID == r.EntryID {
				delete(records.Fingerprints, x.ID)
			}
		}
		if err := saveStateLocked(); err != nil {
			return jsonError(500, "配置已删除，但历史清理失败，请刷新")
		}
	}
	startPatrolLoopLocked()
	return managementResponse{}
}
