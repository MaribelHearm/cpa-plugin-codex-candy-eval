package plugin

import (
	"encoding/json"
	"slices"
	"strings"
	"time"

	"cpa-codex-candy-eval/internal/cachetrack/fingerprint"
)

const (
	attemptTTL  = 15 * time.Minute
	chainTTL    = 5 * time.Minute
	maxAttempts = 256
	maxChains   = 1024
	lookback    = 12
	// A search window for nearby token boundaries, not a provider-specific offset.
	nearTokens = 16
)

type attempt struct {
	seen, canceled                   time.Time
	session, parent, affinity        string
	internal, fork, compact          bool
	fp                               *fingerprint.Result
	auth, request, trace, selection  string
	group, format, reason            string
	protocol, system, tools, options string
	prefix                           []string
}

type boundary struct {
	at    time.Time
	input int64
	count int
	hash  string
}

type chain struct {
	target                           trafficTarget
	model, group, effort, request    string
	protocol, system, tools, options string
	end                              time.Time
	turns                            []boundary
}

var attempts []attempt
var chains = map[string]chain{}

func expireLocked(now time.Time) {
	attempts = slices.DeleteFunc(attempts, func(a attempt) bool {
		return now.Sub(a.seen) > attemptTTL || !a.canceled.IsZero() && now.Sub(a.canceled) > 15*time.Second
	})
	for session, c := range chains {
		if now.Sub(c.end) > chainTTL {
			delete(chains, session)
		}
	}
}

func flag(v any) bool {
	switch v {
	case true, "true", "1", "yes", float64(1):
		return true
	}
	return false
}

// Interception is pre-executor. Neither headers nor messages enter the pending queue.
func intercept(raw []byte) {
	// Never wait on a management write in the forwarding path.
	if !mu.TryLock() {
		return
	}
	cfg := watch.Observe
	tracking := cache != nil
	limit := 0
	if tracking && cache.cfg.TraceEnabled {
		limit = cache.cfg.MaxMessageHashes
	}
	mu.Unlock()
	if (!cfg.Enabled && !tracking) || len(raw) > 46<<20 {
		return
	}
	var q struct {
		RequestID, TraceID, Model, RequestedModel, SourceFormat, ToFormat string
		Metadata                                                          map[string]any
		Body                                                              []byte
	}
	if json.Unmarshal(raw, &q) != nil {
		return
	}
	text := func(k string) string { s, _ := q.Metadata[k].(string); return s }
	a := attempt{seen: time.Now(), auth: text("selected_auth_id"), selection: text("selection_id"), request: q.RequestID, trace: q.TraceID, format: q.ToFormat,
		session: text("canonical_session_id"), parent: text("parent_session_id"), affinity: text("lcp_affinity_session_id"), fork: flag(q.Metadata["is_fork"]),
		internal: text("source") == "plugin_host_model_callback" || text("model_execution_source") == "plugin_host_model_callback",
		compact:  flag(q.Metadata["is_compaction"]) || strings.HasSuffix(text("request_path"), "/responses/compact") || strings.HasSuffix(text("alt"), "responses/compact") || strings.Contains(q.ToFormat, "responses/compact") || strings.Contains(q.SourceFormat, "responses/compact")}
	selected := cfg.Enabled && !a.internal && slices.ContainsFunc(cfg.Targets, func(t trafficTarget) bool {
		return t.AuthID == a.auth && (t.Model == q.Model || t.Model == q.RequestedModel)
	})
	if (!tracking && !selected) || (a.selection == "" && a.request == "" && a.trace == "") {
		return
	}
	if selected {
		a.group = cfg.Groups[a.auth]
		limit = max(limit, 1024)
	}
	if limit > 0 && len(q.Body) > 0 {
		fp := fingerprint.Extract(q.SourceFormat, q.ToFormat, q.Body, limit)
		a.fp = &fp
	}
	switch {
	case a.compact:
		a.reason = "compact"
	case a.fork:
		a.reason = "fork"
	case a.fp == nil || !selected:
		a.reason = "missing"
	default:
		fp := a.fp
		switch {
		case fp.HashesTruncated || fp.MessageCount > 1024:
			a.reason = "truncated"
		case fp.IsContinuation:
			a.reason = "partial"
		case fp.ParseSkipped || len(fp.PrefixHashes) == 0:
			a.reason = "missing"
		default:
			a.protocol, a.system, a.tools, a.options = fp.Protocol, fp.SystemHash, fp.ToolsHash, fp.OptionsHash
			a.prefix = fp.PrefixHashes
		}
	}
	if !mu.TryLock() {
		return
	}
	defer mu.Unlock()
	if !watch.Observe.Enabled && cache == nil || runCtx.Err() != nil {
		return
	}
	expireLocked(time.Now())
	if len(attempts) >= maxAttempts {
		// Evicting only one attempt can make a retry look uniquely matched.
		attempts = nil
		clear(chains)
		return
	}
	attempts = append(attempts, a)
}

func completeAttempt(raw []byte) {
	var event struct{ RequestID, TraceID, Outcome string }
	if json.Unmarshal(raw, &event) != nil || (event.Outcome != "rejected" && event.Outcome != "canceled") || !mu.TryLock() {
		return
	}
	defer mu.Unlock()
	attempts = slices.DeleteFunc(attempts, func(a attempt) bool {
		return event.Outcome == "rejected" && sameRequest(a, event.RequestID, event.TraceID)
	})
	if event.Outcome == "canceled" {
		for i, a := range attempts {
			if sameRequest(a, event.RequestID, event.TraceID) {
				attempts[i].canceled = time.Now()
			}
		}
	}
}

func sameRequest(a attempt, request, trace string) bool {
	if request != "" {
		return a.request == request
	}
	return trace != "" && a.trace == trace
}

func matchAttemptLocked(r usageRecord) (attempt, string) {
	expireLocked(time.Now())
	var matches []int
	kind := "request"
	for i, a := range attempts {
		if a.auth != r.AuthID {
			continue
		}
		if a.selection != "" && r.SelectionID != "" {
			if a.selection != r.SelectionID {
				continue
			}
			if kind != "selection" {
				kind = "selection"
				matches = nil
			}
		} else {
			if kind == "selection" {
				continue
			}
			// CPA may issue a distinct RequestID to the executor while retaining TraceID.
			if a.trace != "" && r.TraceID != "" {
				if a.trace != r.TraceID {
					continue
				}
				kind = "trace"
			} else if a.request == "" || a.request != r.RequestID {
				continue
			}
		}
		matches = append(matches, i)
	}
	if len(matches) == 0 {
		return attempt{reason: "unmatched"}, "none"
	}
	a := attempts[matches[0]]
	for _, i := range slices.Backward(matches) {
		attempts = slices.Delete(attempts, i, i+1)
	}
	if len(matches) > 1 {
		return attempt{reason: "ambiguous"}, "ambiguous"
	}
	return a, kind
}

func requestKey(r usageRecord) string {
	if r.TraceID != "" {
		return r.TraceID
	}
	return r.RequestID
}

func diagnoseLocked(x *observation, a attempt, r usageRecord) {
	prev, ok := chains[x.Session]
	delete(chains, x.Session)
	switch {
	case x.Failed:
		x.Boundary = "failed"
	case a.reason != "":
		x.Boundary = a.reason
	case r.RequestedAt.IsZero() || !x.At.Equal(r.RequestedAt) || r.Latency <= 0 || x.Input <= 0:
		x.Boundary = "incomplete"
	case ok && (x.At.Before(prev.end) || prev.request != "" && prev.request == requestKey(r)):
		x.Boundary = "overlap"
	}
	if x.Boundary != "" {
		return
	}
	c := chain{target: x.trafficTarget, model: x.UpstreamModel, group: x.Group, effort: x.Effort, request: requestKey(r),
		protocol: a.protocol, system: a.system, tools: a.tools, options: a.options, end: x.At.Add(r.Latency)}
	switch {
	case !ok:
		x.Boundary = "start"
	case prev.target != c.target || prev.model != c.model || prev.group != c.group || prev.effort != c.effort:
		x.Boundary = "target"
	case x.At.Sub(prev.turns[len(prev.turns)-1].at) >= chainTTL:
		x.Boundary = "gap"
	case prev.system != c.system || prev.tools != c.tools:
		x.Boundary = "prompt"
	case prev.options != c.options || prev.protocol != c.protocol:
		x.Boundary = "options"
	default:
		last := prev.turns[len(prev.turns)-1]
		if last.count >= len(a.prefix) || a.prefix[last.count-1] != last.hash || x.Input <= last.input {
			x.Boundary = "prefix"
		} else {
			c.turns = prev.turns
			x.Boundary = "no_match"
			for i, b := range c.turns {
				delta := b.input - x.Cached
				if x.Cached <= 0 || delta < 0 || delta > nearTokens || a.prefix[b.count-1] != b.hash {
					continue
				}
				if x.Lag != 0 {
					x.Lag, x.Delta, x.CandidateAt, x.Boundary = 0, 0, time.Time{}, "multiple"
					break
				}
				x.Lag, x.Delta, x.CandidateAt, x.Boundary = len(c.turns)-i, delta, b.at, "candidate"
			}
		}
	}
	c.turns = append(c.turns, boundary{x.At, x.Input, len(a.prefix), a.prefix[len(a.prefix)-1]})
	if len(c.turns) > lookback {
		c.turns = c.turns[1:]
	}
	if len(chains) >= maxChains {
		clear(chains)
	}
	chains[x.Session] = c
}
