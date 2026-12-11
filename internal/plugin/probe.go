package plugin

import (
	"net/http"
	"strings"
)

// probeSessionPrefix marks the plugin's own requests, so its usage observer never counts them as traffic.
const probeSessionPrefix = "candy-probe-"

// defaultProbeUserAgent marks probes in CPA's usage records, so usage statistics can tell them from
// real traffic. CPA rewrites the outbound User-Agent of each AIHub group anyway, so the upstream sees the
// same client for probes and real requests.
const defaultProbeUserAgent = "candy-probe/" + pluginVersion

// probeTurn builds a small Responses request shaped like the real traffic (/v1/responses, a reasoning
// effort, streamed, not stored), so a channel that treats requests by endpoint or effort answers a probe
// as it answers real use. Unlike codexTurn it carries no Codex context: the prompt is the whole input.
func probeTurn(model, effort, prompt string, maxOutput int, userAgent string) (map[string]any, http.Header) {
	session := probeSessionPrefix + uuidV7().String()
	body := map[string]any{
		"model": model,
		"input": []map[string]any{{
			"type": "message", "role": "user",
			"content": []map[string]string{{"type": "input_text", "text": prompt}},
		}},
		"stream": true, "store": false, "prompt_cache_key": session,
	}
	if effort != "" && effort != "none" {
		body["reasoning"] = map[string]string{"effort": effort}
	}
	if maxOutput > 0 {
		body["max_output_tokens"] = maxOutput
	}
	if strings.TrimSpace(userAgent) == "" {
		userAgent = defaultProbeUserAgent
	}
	headers := http.Header{
		"Accept":       {"text/event-stream"},
		"Content-Type": {"application/json"},
		"User-Agent":   {userAgent},
		"Session_id":   {session},
	}
	return body, headers
}

// routedModel is the model name CPA routes to auth: credentials that carry a prefix only serve
// "<prefix>/<model>" (with force-model-prefix on, unprefixed names never reach them).
func routedModel(auth credential, model string) string {
	prefix := strings.Trim(strings.TrimSpace(auth.Prefix), "/")
	if prefix == "" || strings.HasPrefix(model, prefix+"/") {
		return model
	}
	return prefix + "/" + model
}
