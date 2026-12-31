package plugin

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"gopkg.in/yaml.v3"

	"cpa-codex-candy-eval/internal/cachetrack/abi"
	"cpa-codex-candy-eval/internal/cachetrack/storage"
	"cpa-codex-candy-eval/internal/cachetrack/tracker"
	cacheui "cpa-codex-candy-eval/internal/cachetrack/ui"
)

var cacheFields = []map[string]any{
	{"name": "cache_enabled", "type": "boolean", "default": false, "description": "记录网关缓存指标"},
	{"name": "trace_enabled", "type": "boolean", "default": true, "description": "缓存页记录消息摘要，支持前缀差异对比"},
	{"name": "retention_days", "type": "integer", "default": 14, "description": "缓存明细保留天数，0 仅按容量清理"},
	{"name": "max_disk_mb", "type": "integer", "default": 200, "description": "缓存明细容量上限（MiB）"},
	{"name": "max_message_hashes", "type": "integer", "default": 512, "description": "每笔缓存明细最多保存的消息摘要数"},
	{"name": "data_dir", "type": "string", "default": "plugins/cache-tracker", "description": "缓存明细专用目录"},
}

type cacheRuntime struct {
	cfg               abi.PluginConfig
	store             *storage.Store
	key               []byte
	queue             chan tracker.Record
	done              chan struct{}
	dropped, failures atomic.Uint64
}

var cacheChange sync.Mutex
var cache *cacheRuntime
var cacheError string

func (c *cacheRuntime) alias(scope, value string) string {
	if value == "" {
		return ""
	}
	h := hmac.New(sha256.New, c.key)
	h.Write([]byte(scope))
	h.Write([]byte{0})
	h.Write([]byte(value))
	return hex.EncodeToString(h.Sum(nil)[:12])
}

func (c *cacheRuntime) anonymize(rec *tracker.Record, client string) {
	rec.AuthID = c.alias("credential", rec.AuthID)
	rec.TraceID = c.alias("trace", rec.TraceID)
	rec.RequestID = c.alias("request", rec.RequestID)
	rec.SessionID = c.alias("session:"+client, rec.SessionID)
	rec.ParentSessionID = c.alias("session:"+client, rec.ParentSessionID)
	rec.LCPAffinitySessionID = c.alias("session:"+client, rec.LCPAffinitySessionID)
	rec.EffectiveSessionKey = tracker.ResolveSessionKey(rec)
}

func openCache(cfg abi.PluginConfig) (*cacheRuntime, error) {
	dir := cfg.DataDir
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	if st, err := os.Lstat(dir); err != nil || !st.IsDir() || st.Mode().Perm()&0077 != 0 {
		return nil, errors.New("cache directory must be private")
	}
	path := filepath.Join(dir, ".aliases")
	key, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		key = make([]byte, 32)
		if _, err = rand.Read(key); err != nil {
			return nil, err
		}
		f, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return nil, e
		}
		_, err = f.Write(key)
		if e = f.Close(); e != nil {
			return nil, e
		}
	}
	if err != nil || len(key) != 32 {
		return nil, errors.New("cache identity unavailable")
	}
	c := &cacheRuntime{cfg: cfg, key: key, queue: make(chan tracker.Record, 256), done: make(chan struct{})}
	c.store, err = storage.OpenWithReader(dir, cfg, time.Now, func(r *tracker.Record) {
		// Standalone records predate client-scoped aliases. Never expose their raw IDs or join across this boundary.
		if !strings.HasPrefix(r.ID, "ct-") {
			c.anonymize(r, "legacy")
		}
	})
	if err != nil {
		return nil, err
	}
	go func() {
		defer close(c.done)
		defer c.store.Close()
		for row := range c.queue {
			if _, err := c.store.Append(row); err != nil {
				c.failures.Add(1)
			}
		}
	}()
	return c, nil
}

func configureCache(raw []byte) {
	cacheChange.Lock()
	defer cacheChange.Unlock()
	cfg := abi.DefaultPluginConfig()
	cfg.DataDir = filepath.Join(filepath.Dir(statePath), "cache-tracker")
	err := yaml.Unmarshal(raw, &cfg)
	if strings.HasPrefix(cfg.DataDir, "~/") {
		if home, e := os.UserHomeDir(); e == nil {
			cfg.DataDir = filepath.Join(home, cfg.DataDir[2:])
		}
	}
	mu.Lock()
	old := cache
	if err != nil || cfg.Enabled && (cfg.RetentionDays < 0 || cfg.MaxDiskMB < 1 || cfg.MaxMessageHashes < 1 || cfg.MaxMessageHashes > 8192 || strings.TrimSpace(cfg.DataDir) == "") {
		cacheError = "缓存配置无效，未应用"
		mu.Unlock()
		return
	}
	cacheError = ""
	if old != nil && cfg.Enabled && old.cfg.DataDir == cfg.DataDir {
		changed := old.cfg != cfg
		old.cfg = cfg
		mu.Unlock()
		if changed {
			old.store.UpdateConfig(cfg)
		}
		return
	}
	cache = nil
	if old != nil {
		close(old.queue)
	}
	mu.Unlock()
	if old != nil {
		<-old.done
	}
	if !cfg.Enabled {
		return
	}
	next, err := openCache(cfg)
	mu.Lock()
	defer mu.Unlock()
	if err != nil {
		cacheError = "缓存明细库不可用，请检查目录、权限和容量"
		return
	}
	cache = next
}

func cacheResponse(req managementRequest) managementResponse {
	cacheChange.Lock()
	defer cacheChange.Unlock()
	mu.Lock()
	c, msg := cache, cacheError
	mu.Unlock()
	path := strings.TrimPrefix(strings.TrimRight(req.Path, "/"), managementBase+"/cache")
	if c == nil {
		if path == "/status" {
			return jsonResponse(200, map[string]any{"cache_enabled": false, "cache_error": msg})
		}
		return jsonError(http.StatusServiceUnavailable, "缓存追踪未启用或不可用")
	}
	cfg := c.cfg
	h := cacheui.NewHandler(c.store, func() (abi.PluginConfig, bool) { return cfg, true })
	result := h.Handle(abi.ManagementRequest{Method: req.Method, Path: path, Query: req.Query, Body: req.Body})
	if path == "/status" && result.StatusCode == 200 {
		var status map[string]any
		if json.Unmarshal(result.Body, &status) != nil {
			return jsonError(500, "缓存状态读取失败")
		}
		status["cache_enabled"], status["cache_error"] = true, msg
		status["dropped"], status["write_errors"] = c.dropped.Load(), c.failures.Load()
		return jsonResponse(200, status)
	}
	return managementResponse{StatusCode: result.StatusCode, Headers: result.Headers, Body: result.Body}
}

func recordCacheLocked(r usageRecord, a attempt, internal bool) string {
	c := cache
	if c == nil || runCtx.Err() != nil {
		return ""
	}
	rec := tracker.Record{
		ID: "ct-" + uuidV7().String(), Timestamp: time.Now(), TraceID: r.TraceID, RequestID: r.RequestID,
		Provider: r.Provider, ExecutorType: r.ExecutorType, Model: r.Model, Alias: r.Alias, AuthID: r.AuthID,
		SessionID: r.SessionID, ParentSessionID: r.ParentSessionID, LCPAffinitySessionID: a.affinity,
		Stream: r.Stream, Failed: r.Failed, LatencyMs: r.Latency.Milliseconds(), TTFTMs: r.TTFT.Milliseconds(),
		Tokens: tracker.NormalizeUsage(r, a.format), TraceEnabled: c.cfg.TraceEnabled, RecordKind: "main",
		StatusCode: 200, IsFork: a.fork, IsCompaction: a.compact,
	}
	if a.session != "" {
		rec.SessionID = a.session
	}
	if a.parent != "" {
		rec.ParentSessionID = a.parent
	}
	if rec.TraceID == "" {
		rec.TraceID = a.trace
	}
	if rec.RequestID == "" {
		rec.RequestID = a.request
	}
	if r.Failed {
		rec.StatusCode = r.Failure.StatusCode
		if rec.StatusCode == 0 {
			rec.StatusCode = 500
		}
	}
	switch {
	case internal || a.internal:
		rec.RecordKind = "internal_subcall"
	case a.compact:
		rec.RecordKind = "compact"
	case r.Generate != nil && !*r.Generate:
		rec.RecordKind = "non_generate"
	}
	if a.fp != nil && c.cfg.TraceEnabled {
		fp := *a.fp
		if limit := c.cfg.MaxMessageHashes; len(fp.MessageHashes) > limit {
			fp.MessageHashes = fp.MessageHashes[:limit]
			fp.PrefixHashes = fp.PrefixHashes[:limit]
			fp.HashesTruncated = true
		}
		rec.HasFingerprint = true
		rec.Fingerprint = &fp
	}
	c.anonymize(&rec, r.APIKey)
	select {
	case c.queue <- rec:
		return rec.ID
	default:
		c.dropped.Add(1)
		return ""
	}
}
