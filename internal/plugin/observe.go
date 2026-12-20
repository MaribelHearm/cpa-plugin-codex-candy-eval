package plugin

import (
	"errors"
	"fmt"
	"hash/maphash"
	"slices"
	"strings"
	"time"
)

type observationConfig struct {
	Enabled bool            `json:"enabled"`
	Targets []trafficTarget `json:"targets"`
}

func (o observationConfig) validate(auths []credential) error {
	if len(o.Targets) > 50 || o.Enabled && len(o.Targets) == 0 {
		return errors.New("请选择 1–50 个观测目标")
	}
	for i := range o.Targets {
		t := &o.Targets[i]
		t.Model = strings.TrimSpace(t.Model)
		if !t.valid(auths) || slices.Contains(o.Targets[:i], *t) {
			return errors.New("请检查观测凭据、模型及重复项")
		}
	}
	return nil
}

type observation struct {
	trafficTarget
	At        time.Time `json:"at"`
	Session   string    `json:"session"`
	Input     int64     `json:"input"`
	Cached    int64     `json:"cached"`
	Output    int64     `json:"output"`
	Reasoning int64     `json:"reasoning"`
	First     float64   `json:"first_ms"`
	Speed     float64   `json:"speed"`
	Failed    bool      `json:"failed"`
}

// The in-memory window and session aliases expire with the plugin instance.
const observationLimit = 300

var observations []observation
var sessionSeed = maphash.MakeSeed()

func observeLocked(r usageRecord, at time.Time) {
	if !watch.Observe.Enabled || strings.TrimSpace(r.SessionID) == "" {
		return
	}
	for _, model := range []string{r.Model, r.Alias} {
		t := trafficTarget{r.AuthID, model}
		if !slices.Contains(watch.Observe.Targets, t) {
			continue
		}
		var h maphash.Hash
		h.SetSeed(sessionSeed)
		h.WriteString(r.APIKey)
		h.WriteByte(0)
		h.WriteString(r.SessionID)
		d := r.Detail
		x := observation{trafficTarget: t, At: at, Session: fmt.Sprintf("%016x", h.Sum64()), Failed: r.Failed,
			Input: max(0, d.InputTokens), Cached: max(0, d.CacheReadTokens), Output: max(0, d.OutputTokens), Reasoning: max(0, d.ReasoningTokens)}
		write := max(0, d.CacheCreationTokens)
		if strings.Contains(strings.ToLower(r.Provider), "claude") || strings.EqualFold(r.Provider, "anthropic") {
			x.Input += x.Cached + write
		} else {
			if x.Cached == 0 && write == 0 {
				x.Cached = max(0, d.CachedTokens)
			}
			x.Input = max(x.Input, x.Cached+write)
		}
		if r.TTFT > 0 {
			x.First = float64(r.TTFT) / float64(time.Millisecond)
			if r.Latency > r.TTFT {
				x.Speed = float64(x.Output) / (r.Latency - r.TTFT).Seconds()
			}
		}
		if len(observations) >= observationLimit {
			observations = slices.Delete(observations, 0, 1)
		}
		observations = append(observations, x)
		return
	}
}

func trimObservationsLocked() {
	observations = slices.DeleteFunc(observations, func(x observation) bool {
		return !watch.Observe.Enabled || !slices.Contains(watch.Observe.Targets, x.trafficTarget)
	})
}
