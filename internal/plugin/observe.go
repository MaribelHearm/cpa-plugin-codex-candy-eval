package plugin

import (
	"encoding/json"
	"errors"
	"fmt"
	"hash/maphash"
	"os"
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

const observationLimit = 300

var observations []observation
var sessionSeed = maphash.MakeSeed()

// Only hot-swap builds opt into a one-shot, private tmpfs handoff. The alias seed never leaves its instance.
var observationHandoff string

func takeObservationsLocked() {
	if observationHandoff == "" || !watch.Observe.Enabled || len(observations) != 0 {
		return
	}
	info, err := os.Lstat(observationHandoff)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0o600 || info.Size() > 1<<20 {
		return
	}
	if age := time.Since(info.ModTime()); age < 0 || age > time.Minute {
		return
	}
	var window struct {
		Revision uint64        `json:"revision"`
		Samples  []observation `json:"samples"`
	}
	raw, err := os.ReadFile(observationHandoff)
	if err != nil || json.Unmarshal(raw, &window) != nil || window.Revision != watch.Revision || len(window.Samples) > observationLimit {
		return
	}
	for _, x := range window.Samples {
		if !slices.Contains(watch.Observe.Targets, x.trafficTarget) || x.At.IsZero() || x.At.After(time.Now()) || len(x.Session) != 16 {
			return
		}
	}
	if os.Remove(observationHandoff) != nil {
		return
	}
	observations = window.Samples
	for _, x := range observations {
		if !x.Failed {
			updateTrafficLocked(usageRecord{AuthID: x.AuthID, Model: x.Model}, x.At)
		}
	}
}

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
