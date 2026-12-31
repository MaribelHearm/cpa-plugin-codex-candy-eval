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

	"cpa-codex-candy-eval/internal/cachetrack/tracker"
)

type observationConfig struct {
	Persist bool              `json:"persist"`
	Groups  map[string]string `json:"groups,omitempty"`
	Enabled bool              `json:"enabled"`
	Targets []trafficTarget   `json:"targets"`
}

func (o observationConfig) validate(auths []credential) error {
	if len(o.Targets) > 50 || o.Enabled && len(o.Targets) == 0 {
		return errors.New("请选择 1–50 个观测目标")
	}
	for id, group := range o.Groups {
		if !validLabel(group) || !slices.ContainsFunc(o.Targets, func(t trafficTarget) bool { return t.AuthID == id }) {
			return errors.New("请检查分组名和对应的业务凭据")
		}
		o.Groups[id] = strings.TrimSpace(group)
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
	ID            int64     `json:"id,omitempty"`
	CacheID       string    `json:"cache_id,omitempty"`
	At            time.Time `json:"at"`
	Group         string    `json:"group,omitempty"`
	GroupSource   string    `json:"group_source"`
	UpstreamModel string    `json:"upstream_model,omitempty"`
	Effort        string    `json:"effort,omitempty"`
	Write         int64     `json:"write"`
	Latency       float64   `json:"latency_ms"`
	Status        int       `json:"status,omitempty"`
	Join          string    `json:"join,omitempty"`
	Boundary      string    `json:"boundary,omitempty"`
	Lag           int       `json:"lag,omitempty"`
	Delta         int64     `json:"delta,omitempty"`
	CandidateAt   time.Time `json:"candidate_at,omitzero"`
	Session       string    `json:"session"`
	Input         int64     `json:"input"`
	Cached        int64     `json:"cached"`
	Output        int64     `json:"output"`
	Reasoning     int64     `json:"reasoning"`
	First         float64   `json:"first_ms"`
	Speed         float64   `json:"speed"`
	Failed        bool      `json:"failed"`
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
		if !slices.Contains(watch.Observe.Targets, x.trafficTarget) || x.At.IsZero() || x.At.After(time.Now()) || len(x.Session) != 16 && (!watch.Observe.Persist || len(x.Session) != 24) {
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

func observationSessionLocked(r usageRecord) string {
	if watch.Observe.Persist && journal != nil {
		return journal.alias(r.APIKey, r.SessionID)
	}
	var h maphash.Hash
	h.SetSeed(sessionSeed)
	h.WriteString(r.APIKey)
	h.WriteByte(0)
	h.WriteString(r.SessionID)
	return fmt.Sprintf("%016x", h.Sum64())
}

func observeLocked(r usageRecord, at time.Time, a attempt, join, cacheID string) {
	if !watch.Observe.Enabled || runCtx.Err() != nil || strings.TrimSpace(r.SessionID) == "" {
		return
	}
	session := observationSessionLocked(r)
	if r.Generate != nil && !*r.Generate {
		delete(chains, session)
		return
	}
	for _, model := range []string{r.Model, r.Alias} {
		t := trafficTarget{r.AuthID, model}
		if !slices.Contains(watch.Observe.Targets, t) {
			continue
		}
		d := tracker.NormalizeUsage(r, a.format)
		x := observation{trafficTarget: t, CacheID: cacheID, At: at, Session: session, Failed: r.Failed,
			Group: a.group, GroupSource: "unknown", Join: join, Status: r.Failure.StatusCode,
			Input: d.EffectiveInput, Cached: d.CacheRead, Write: d.CacheWrite, Output: d.Output, Reasoning: d.Reasoning,
			Latency: float64(max(0, r.Latency)) / float64(time.Millisecond)}
		if x.Group != "" {
			x.GroupSource = "manual"
		}
		if validModelName(r.Model, true) {
			x.UpstreamModel = r.Model
		}
		if validEffort(r.ReasoningEffort) || r.ReasoningEffort == "max" {
			x.Effort = r.ReasoningEffort
		}
		if r.TTFT > 0 {
			x.First = float64(r.TTFT) / float64(time.Millisecond)
			if r.Latency > r.TTFT {
				x.Speed = float64(x.Output) / (r.Latency - r.TTFT).Seconds()
			}
		}
		diagnoseLocked(&x, a, r)
		if watch.Observe.Persist {
			enqueueLocked(x)
		}
		if len(observations) >= observationLimit {
			observations = slices.Delete(observations, 0, 1)
		}
		observations = append(observations, x)
		return
	}
	delete(chains, session)
}

func trimObservationsLocked() {
	observations = slices.DeleteFunc(observations, func(x observation) bool {
		return !watch.Observe.Enabled || !slices.Contains(watch.Observe.Targets, x.trafficTarget)
	})
}
