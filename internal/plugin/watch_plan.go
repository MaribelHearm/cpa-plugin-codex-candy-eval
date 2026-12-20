package plugin

import (
	"errors"
	"slices"
	"strings"
	"time"
)

type trafficTarget struct {
	AuthID string `json:"auth_id"`
	Model  string `json:"model"`
}

type watchLane struct {
	Enabled bool `json:"enabled"`
	Minutes int  `json:"minutes"`
}

type watchPlan struct {
	Idle   watchLane     `json:"idle"`
	Busy   watchLane     `json:"busy"`
	Window int           `json:"window"`
	Target trafficTarget `json:"target"`
}

func (t trafficTarget) valid(auths []credential) bool {
	return t.AuthID != "" && validModelName(t.Model, false) && slices.ContainsFunc(auths, func(a credential) bool { return a.ID == t.AuthID })
}

func (p *watchPlan) validate(c *watchChannel, model string, auths []credential) error {
	if p.Window < 1 || p.Window > 1440 || p.Idle.Minutes < 5 || p.Idle.Minutes > 10080 || p.Busy.Minutes < 5 || p.Busy.Minutes > 10080 {
		return errors.New("检测间隔须为 5–10080 分钟，流量窗口须为 1–1440 分钟")
	}
	if c.Kind != "api" {
		p.Target.AuthID = c.AuthID
	}
	p.Target.Model = strings.TrimSpace(p.Target.Model)
	if p.Target.AuthID == "" && !p.Busy.Enabled {
		p.Target = trafficTarget{}
		return nil
	}
	if p.Target.Model == "" {
		p.Target.Model = model
	}
	if !p.Target.valid(auths) {
		return errors.New("请选择要关联的 CPA 业务凭据和模型")
	}
	return nil
}

func (e watchEntry) automatic() bool {
	if !e.Enabled {
		return false
	}
	if e.Auto == nil {
		return e.Every > 0
	}
	return e.Auto.Idle.Enabled || e.Auto.Busy.Enabled
}

// One shared clock prevents an immediate second test when traffic changes lanes.
func (e watchEntry) scheduleLocked(now time.Time) (string, time.Time) {
	if !e.automatic() {
		return "", time.Time{}
	}
	if e.Auto == nil {
		return "schedule", e.Next
	}
	p := e.Auto
	lane, source := p.Idle, "schedule-idle"
	if at := modelTraffic[p.Target]; !at.IsZero() && now.Sub(at) <= time.Duration(p.Window)*time.Minute {
		lane, source = p.Busy, "schedule-busy"
	}
	if !lane.Enabled {
		return source, time.Time{}
	}
	return source, e.AutoSince.Add(time.Duration(lane.Minutes) * time.Minute)
}

func (e watchEntry) dueLocked(now time.Time) bool {
	mode, next := e.scheduleLocked(now)
	return (mode == "schedule" || !next.IsZero()) && !next.After(now)
}

// Only configured targets need a traffic timestamp. No session data is used for scheduling.
var modelTraffic = map[trafficTarget]time.Time{}

func updateTrafficLocked(r usageRecord, at time.Time) {
	for _, model := range []string{r.Model, r.Alias} {
		if model == "" {
			continue
		}
		t := trafficTarget{r.AuthID, model}
		if prev, ok := modelTraffic[t]; ok && at.After(prev) {
			modelTraffic[t] = at
		}
	}
}

func indexTrafficLocked() {
	next := make(map[trafficTarget]time.Time)
	for _, c := range watch.Channels {
		for _, e := range c.Entries {
			if e.Auto != nil && e.Auto.Target.AuthID != "" {
				t := e.Auto.Target
				next[t] = modelTraffic[t]
			}
		}
	}
	modelTraffic = next
}
