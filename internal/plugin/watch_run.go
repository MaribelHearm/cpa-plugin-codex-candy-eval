package plugin

import (
	"context"
	"errors"
	"fmt"
	"time"

	"cpa-codex-candy-eval/internal/fingerprint"
)

func hasScheduleLocked() bool {
	for _, c := range watch.Channels {
		for _, e := range c.Entries {
			if e.automatic() {
				return true
			}
		}
	}
	return false
}

// Run one due entry per tick, in the same loop as existing budgeted patrols.
func watchStep(ctx context.Context) {
	mu.Lock()
	now := patrolNow()
	var due [][2]string
	for _, c := range watch.Channels {
		for _, e := range c.Entries {
			if e.dueLocked(now) {
				due = append(due, [2]string{c.ID, e.ID})
			}
		}
	}
	mu.Unlock()
	if len(due) == 0 || ctx.Err() != nil {
		return
	}
	auths, _ := credentials()
	mu.Lock()
	defer mu.Unlock()
	for _, ids := range due {
		done := make(chan struct{})
		if err := startWatchLocked(ctx, ids[0], ids[1], auths, true, done); err == nil {
			mu.Unlock()
			<-done
			mu.Lock()
			return
		}
	}
}

func startWatchLocked(ctx context.Context, cid, eid string, auths []credential, scheduled bool, done chan struct{}) error {
	if ctx.Err() != nil || watchError != "" || stateLoadError != nil {
		return errors.New("巡检已停止或无法读取状态")
	}
	c, e := watch.find(cid, eid)
	if e == nil || !e.Enabled {
		return errors.New("条目不存在或已停用")
	}
	if running[e.ID] != nil {
		return errors.New("该条目正在测试")
	}
	now := patrolNow()
	cfg := patrolCfg
	if scheduled && (!e.dueLocked(now) || patrolCfgError != "") {
		return errors.New("尚未到测试时间或巡检配置有误")
	}
	opts := fingerprintOptions{Model: e.Model, RequestModel: e.RequestModel, EntryID: e.ID, Effort: e.Effort, Source: "manual", MaxOutputTokens: cfg.MaxOutputTokens, Timeout: cfg.Timeout, Attempts: cfg.Attempts, UserAgent: cfg.UserAgent}
	if e.Auto != nil && e.Auto.Target.AuthID != "" {
		target := e.Auto.Target
		opts.Target = &target
	} else if c.Kind != "api" {
		opts.Target = &trafficTarget{c.AuthID, e.RequestModel}
	}
	a := credential{ID: e.ID, Name: c.Name}
	if scheduled && c.Kind != "oauth" && !budgetLeftLocked(now, cfg) {
		return errors.New("今日预算已用完")
	}
	if c.Kind != "api" {
		var ok bool
		a, ok = watchAuth(auths, c.Kind, c.AuthID)
		if !ok || a.Disabled || a.Unavailable {
			return errors.New("CPA 凭据不可用")
		}
		if running[a.ID] != nil {
			return errors.New("该账号正在测试")
		}
	} else {
		opts.DirectBase = c.BaseURL
		opts.DirectKey = watch.Keys[e.ID]
		if opts.DirectKey == "" || opts.DirectBase == "" {
			return errors.New("渠道缺少地址或 Key")
		}
	}
	if scheduled {
		opts.Source, _ = e.scheduleLocked(now)
		if e.Auto != nil {
			e.AutoSince = now
		} else {
			e.Next = now.Add(time.Duration(e.Every) * time.Hour)
		}
	}
	e.LastRun = now
	if storeWatch(watch) != nil {
		watchError = "定时状态保存失败，已暂停独立测试"
		return errors.New(watchError)
	}
	run, cancel := context.WithCancel(ctx)
	p := &progress{Test: "fingerprint", Model: e.Model, Total: fingerprint.ChallengeCount, cancel: cancel}
	running[e.ID] = p
	running[a.ID] = p
	tasks.Add(1)
	go func() {
		defer tasks.Done()
		if done != nil {
			defer close(done)
		}
		defer cancel()
		defer func() { mu.Lock(); delete(running, eid); delete(running, a.ID); mu.Unlock() }()
		result := runFingerprint(run, a, opts, p)
		mu.Lock()
		alert := finishWatchLocked(cid, eid, cfg, result, scheduled)
		mu.Unlock()
		if alert != "" && ctx.Err() == nil {
			if err := sendTelegram(cfg, alert); err != nil {
				mu.Lock()
				patrol.LastError = err.Error()
				mu.Unlock()
			}
		}
	}()
	return nil
}

func finishWatchLocked(cid, eid string, cfg patrolConfig, r fingerprintRecord, scheduled bool) string {
	c, e := watch.find(cid, eid)
	if e == nil {
		return ""
	}
	if scheduled && c.Kind != "oauth" {
		budgetLeftLocked(patrolNow(), cfg)
		patrol.SpentUSD += roundCost(r, cfg, e.Multiplier)
		savePatrolLocked()
	}
	if !scheduled || r.Status == "cancelled" {
		return ""
	}
	alert := ""
	if len(r.Others) >= 2 || r.Status == "failed" {
		e.Streak++
	} else {
		e.Streak = 0
	}
	if e.TG && e.Streak == 2 {
		alert = fmt.Sprintf("指纹巡检：%s / %s 连续两轮异常\n参考模型：%s\n本轮状态：%s，明确不一致 %d 条", c.Name, e.Name, e.Model, r.Status, len(r.Others))
	}
	if storeWatch(watch) != nil {
		watchError = "巡检结果保存失败，已暂停独立测试"
	}
	return alert
}
