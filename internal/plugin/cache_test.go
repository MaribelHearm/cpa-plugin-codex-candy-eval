package plugin

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestUnifiedCache(t *testing.T) {
	start := setupObservation(t, true)
	dir := filepath.Join(filepath.Dir(statePath), "cache-tracker")
	config := []byte("cache_enabled: true\ntrace_enabled: true\nmax_message_hashes: 2\n")
	configureCache(config)
	if cache == nil {
		t.Fatal(cacheError)
	}
	interceptTest(t, "private-1", "", 1, nil)
	x := emitUsage(t, sampleUsage(start, "private-1", 30000, 100))
	interceptTest(t, "private-2", "", 3, nil)
	y := emitUsage(t, sampleUsage(start.Add(2*time.Second), "private-2", 31000, 29992))
	if x.CacheID == "" || y.CacheID == x.CacheID || y.Lag != 1 {
		t.Fatal(x, y)
	}
	interceptTest(t, "private-3", "", 2, map[string]any{"source": "plugin_host_model_callback"})
	r := sampleUsage(start.Add(4*time.Second), "private-3", 100, 0)
	raw, _ := json.Marshal(r)
	handleUsage(raw)
	if len(observations) != 2 {
		t.Fatal("internal call mixed into business history")
	}
	configureCache(nil)
	files, _ := filepath.Glob(filepath.Join(dir, "usage-*.jsonl"))
	count := 0
	for _, p := range files {
		raw, err := os.ReadFile(p)
		if err != nil || bytes.Contains(raw, []byte("private-")) || bytes.Contains(raw, []byte(`"auth_id":"a"`)) {
			t.Fatal("cache data exposure", err)
		}
		count += bytes.Count(raw, []byte("\n"))
	}
	if count != 3 {
		t.Fatal("expected one record per callback", count)
	}
	configureCache(config)
	get := func(path string, q url.Values) managementResponse {
		return handleManagement(managementRequest{Method: http.MethodGet, Path: managementBase + "/cache/" + path, Query: q})
	}
	diff := get("records/diff", url.Values{"id": {y.CacheID}})
	if diff.StatusCode != 200 || !bytes.Contains(diff.Body, []byte(x.CacheID)) || !bytes.Contains(diff.Body, []byte(`"hashes_truncated":true`)) {
		t.Fatal(string(diff.Body))
	}
	for kind, total := range map[string]string{"main": "2", "internal_subcall": "1"} {
		res := get("records", url.Values{"kind": {kind}, "range": {"24h"}})
		if !bytes.Contains(res.Body, []byte(`"total":`+total)) {
			t.Fatal(string(res.Body))
		}
	}
	result := handleManagement(managementRequest{Method: http.MethodPost, Path: managementBase + "/cache/purge", Body: []byte(`{"all":true}`)})
	if result.StatusCode != 200 || !bytes.Contains(get("status", nil).Body, []byte(`"record_count":0`)) || len(observations) != 2 {
		t.Fatal("purge scope")
	}
}

func TestUnifiedCacheRegistration(t *testing.T) {
	var env Envelope
	if json.Unmarshal(HandleMethod("management.register", nil), &env) != nil || !env.OK {
		t.Fatal("registration failed")
	}
	var result struct{ Resources, Routes []struct{ Path string } }
	if json.Unmarshal(env.Result, &result) != nil || len(result.Resources) != 1 || result.Resources[0].Path != uiPath {
		t.Fatal("expected one UI resource")
	}
	for _, path := range []string{"status", "summary", "records", "records/diff", "purge"} {
		if !bytes.Contains(env.Result, []byte(managementBase+"/cache/"+path)) {
			t.Fatal(path)
		}
	}
	for _, want := range []string{"tab-cache", "cache-template", "session-drops-body", "diff-drawer", "cache/records/diff", "data-cache-record"} {
		if !bytes.Contains(uiHTML, []byte(want)) {
			t.Fatal(want)
		}
	}
	if bytes.Contains(uiHTML, []byte("/plugins/cpa-cache-tracker/")) {
		t.Fatal("standalone dependency")
	}
}
