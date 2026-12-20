package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"cpa-codex-candy-eval/internal/fingerprint"
)

const (
	fingerprintGlobalConcurrency = 6
	fingerprintMaxText           = 64000
)

// Request styles: workbench sends the bare challenge like the real traffic; codex wraps it in a new
// Codex CLI thread (tools and base instructions, about 30k input tokens).
const (
	styleWorkbench = "workbench"
	styleCodex     = "codex"
)

var fingerprintAliases = map[string]string{
	"gpt-6.1-sol":    "gpt-6-astra",
	"deepseek-flash": "deepseek-v4.1-flash-1017",
}

func fingerprintModelID(model string) string {
	model = strings.ToLower(strings.TrimSpace(model))
	model = model[strings.LastIndex(model, "/")+1:]
	if alias, ok := fingerprintAliases[model]; ok {
		return alias
	}
	return model
}

type fingerprintSample struct {
	fingerprint.Challenge
	Attempts int                  `json:"attempts,omitempty"`
	Text     string               `json:"text,omitempty"`
	Error    string               `json:"error,omitempty"`
	Parsed   int                  `json:"parsed_numbers"`
	Valid    bool                 `json:"accepted"`
	Verdict  *fingerprint.Verdict `json:"verdict,omitempty"`
	Usage    usage                `json:"usage"`
	// Unmetered counts attempts that ended without a usage report.
	Unmetered int `json:"unmetered,omitempty"`
}

type fingerprintRecord struct {
	record
	DetectorRevision string                   `json:"detector_revision"`
	BankBuiltAt      string                   `json:"bank_built_at,omitempty"`
	Concurrency      int                      `json:"concurrency,omitempty"`
	Style            string                   `json:"style,omitempty"`
	Effort           string                   `json:"effort,omitempty"`
	Source           string                   `json:"source,omitempty"`
	Target           *trafficTarget           `json:"traffic_target,omitempty"`
	Independent      bool                     `json:"independent,omitempty"`
	Samples          []fingerprintSample      `json:"samples"`
	Attribution      *fingerprint.Attribution `json:"attribution,omitempty"`
	// Verdicts lists each sample's verdict kind in order (match, close, other, not_model, invalid), so
	// summaries show per-request mixing without the samples.
	Verdicts []string `json:"verdicts,omitempty"`
	// Others names the model each "other" verdict points to, in order.
	Others []string `json:"others,omitempty"`
}

func (r fingerprintRecord) summary() fingerprintRecord {
	r.Samples = nil
	if r.Attribution != nil {
		attribution := *r.Attribution
		attribution.Results, attribution.Diagnostics = nil, nil
		r.Attribution = &attribution
	}
	return r
}

type fingerprintRunRequest struct {
	runRequest
	Concurrency int    `json:"concurrency"`
	Style       string `json:"style"`
	Effort      string `json:"effort"`
}

// fingerprintOptions shape one detection round.
type fingerprintOptions struct {
	Model           string
	RequestModel    string
	EntryID         string
	Target          *trafficTarget
	DirectBase      string
	DirectKey       string
	Style           string
	Effort          string
	Concurrency     int
	MaxOutputTokens int
	Timeout         time.Duration
	Attempts        int
	UserAgent       string
	Source          string
}

func (o fingerprintOptions) withDefaults() fingerprintOptions {
	if o.Style == "" {
		o.Style = styleWorkbench
	}
	if o.Style == styleWorkbench && o.Effort == "" && o.EntryID == "" {
		o.Effort = "high"
	}
	if o.Concurrency == 0 {
		o.Concurrency = fingerprint.ChallengeCount
	}
	if o.MaxOutputTokens == 0 && o.Style == styleWorkbench {
		o.MaxOutputTokens = 6000
	}
	if o.Timeout == 0 {
		o.Timeout = challengeTimeout
	}
	if o.Attempts == 0 {
		o.Attempts = modelAttempts
	}
	if o.Source == "" {
		o.Source = "manual"
	}
	return o
}

var fingerprintSlots = make(chan struct{}, fingerprintGlobalConcurrency)

func fingerprintRunResponse(body []byte) managementResponse {
	var req fingerprintRunRequest
	if err := json.Unmarshal(body, &req); err != nil {
		return jsonError(http.StatusBadRequest, "请求格式错误")
	}
	req.Model = strings.TrimSpace(req.Model)
	if !validModelName(req.Model, false) {
		return jsonError(http.StatusBadRequest, "请选择不含推理强度后缀的模型")
	}
	if req.Concurrency == 0 {
		req.Concurrency = fingerprint.ChallengeCount
	}
	if req.Concurrency < 1 || req.Concurrency > fingerprint.ChallengeCount {
		return jsonError(http.StatusBadRequest, fmt.Sprintf("每凭证并发须为 1–%d", fingerprint.ChallengeCount))
	}
	if req.Style != "" && req.Style != styleWorkbench && req.Style != styleCodex {
		return jsonError(http.StatusBadRequest, "未知请求样式")
	}
	if !validEffort(req.Effort) {
		return jsonError(http.StatusBadRequest, "未知推理强度")
	}
	opts := fingerprintOptions{Model: req.Model, Style: req.Style, Effort: req.Effort, Concurrency: req.Concurrency, UserAgent: patrolUserAgent()}.withDefaults()
	return startRuns("fingerprint", req.runRequest, fingerprint.ChallengeCount,
		func(id string) {
			records.Fingerprints.add(id, fingerprintRecord{record: skippedRecord(req.Model), DetectorRevision: fingerprint.Revision, BankBuiltAt: fingerprint.BankBuiltAt})
		},
		func(ctx context.Context, auth credential, p *progress) { runFingerprint(ctx, auth, opts, p) })
}

func validEffort(effort string) bool {
	switch effort {
	case "", "none", "minimal", "low", "medium", "high", "xhigh":
		return true
	}
	return false
}

// runFingerprint runs one detection round on auth, stores its record and returns it.
func runFingerprint(ctx context.Context, auth credential, opts fingerprintOptions, p *progress) (r fingerprintRecord) {
	opts = opts.withDefaults()
	started := time.Now()
	endProbeWindow := openProbeWindow(auth.ID)
	defer endProbeWindow()
	r = fingerprintRecord{record: newRecord(opts.Model, started), DetectorRevision: fingerprint.Revision, BankBuiltAt: fingerprint.BankBuiltAt,
		Concurrency: opts.Concurrency, Style: opts.Style, Effort: opts.Effort, Source: opts.Source, Target: opts.Target, Independent: opts.DirectBase != ""}
	defer func() {
		mu.Lock()
		defer mu.Unlock()
		if ctx.Err() != nil && p.Done < p.Total {
			r.Status = "cancelled"
		}
		if recovered := recover(); recovered != nil {
			r.Status, r.Error = "failed", fmt.Sprint(recovered)
		}
		r.DurationMS = time.Since(started).Milliseconds()
		id := auth.ID
		if opts.EntryID != "" {
			id = opts.EntryID
		}
		records.Fingerprints.add(id, r)
		_ = saveStateLocked()
	}()
	challenges := fingerprint.Challenges()
	jobs := make(chan int, len(challenges))
	for i := range challenges {
		jobs <- i
	}
	close(jobs)
	var collected [fingerprint.ChallengeCount]collectedFingerprint
	var workers sync.WaitGroup
	for range opts.Concurrency {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for i := range jobs {
				select {
				case fingerprintSlots <- struct{}{}:
				case <-ctx.Done():
					return
				}
				result := collectFingerprintSample(ctx, auth, opts, challenges[i])
				<-fingerprintSlots
				collected[i] = result
				if result.finished {
					mu.Lock()
					p.Done++
					mu.Unlock()
				}
			}
		}()
	}
	workers.Wait()

	expected := fingerprintModelID(opts.Model)
	if opts.EntryID != "" {
		expected = opts.Model
	}
	var replies []fingerprint.Reply
	for _, result := range collected {
		if result.sample.Attempts == 0 {
			continue
		}
		if result.reply.Valid() {
			v := fingerprint.Judge(result.reply, expected)
			result.sample.Verdict = &v
			r.Verdicts = append(r.Verdicts, v.Kind)
			if v.Kind == "other" {
				r.Others = append(r.Others, v.Top)
			}
		} else {
			r.Verdicts = append(r.Verdicts, "invalid")
		}
		r.Samples = append(r.Samples, result.sample)
		replies = append(replies, result.reply)
		r.usage.add(result.sample.Usage)
	}
	r.Attribution = fingerprint.Analyze(replies)
	switch {
	case r.Attribution == nil:
		r.Status, r.Error = "failed", "未采集到有效数字序列"
		if n := len(r.Samples); n > 0 && r.Samples[n-1].Error != "" {
			r.Error = r.Samples[n-1].Error
		}
	case r.Attribution.Used < fingerprint.ChallengeCount:
		r.Status = "partial"
	default:
		r.Status = "completed"
	}
	return r
}

type collectedFingerprint struct {
	sample   fingerprintSample
	reply    fingerprint.Reply
	finished bool
}

func collectFingerprintSample(ctx context.Context, auth credential, opts fingerprintOptions, challenge fingerprint.Challenge) collectedFingerprint {
	empty := fingerprint.Prepare("", challenge.ExpectedCount)
	reply := empty
	accept := func(answer string) error {
		if len(answer) > fingerprintMaxText {
			reply = empty
			return errors.New("回答过长")
		}
		reply = fingerprint.Prepare(answer, challenge.ExpectedCount)
		if !reply.Valid() {
			return errors.New("有效数字不足")
		}
		return nil
	}
	var out modelResponse
	var attempts int
	var err error
	if opts.DirectBase != "" {
		out, attempts, err = askDirect(ctx, opts.DirectBase, opts.DirectKey, opts.RequestModel, opts.Model, opts.Effort, challenge.Instructions, challenge.Prompt, opts.MaxOutputTokens, opts.Timeout, opts.Attempts, accept)
	} else if opts.Style == styleCodex {
		out, attempts, err = askWith(ctx, auth, opts.Model, opts.Timeout, opts.Attempts, accept, func(routed string) (any, http.Header) {
			return codexTurn(auth.ID, routed, opts.Effort, challenge.Instructions, challenge.Prompt)
		})
	} else {
		model := opts.Model
		if opts.RequestModel != "" {
			model = opts.RequestModel
		}
		out, attempts, err = askWith(ctx, auth, model, opts.Timeout, opts.Attempts, accept, func(routed string) (any, http.Header) {
			return probeTurn(routed, opts.Effort, challenge.Prompt, opts.MaxOutputTokens, opts.UserAgent)
		})
	}
	sample := fingerprintSample{Challenge: challenge, Attempts: attempts, Text: reply.Text, Parsed: reply.Count(), Valid: reply.Valid(),
		Usage: out.usage, Unmetered: out.Unmetered}
	if err != nil {
		sample.Error = truncate(err.Error(), 500)
	}
	return collectedFingerprint{sample: sample, reply: reply, finished: !errors.Is(err, context.Canceled)}
}
