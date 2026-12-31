package abi

import "time"

// Only decode the CPA usage fields required for accounting and correlation.
type UsageRecord struct {
	RequestID, TraceID, SelectionID      string
	Model, Alias, Provider, ExecutorType string
	AccessProvider, ReasoningEffort      string
	ParentSessionID                      string
	Stream, IsNativeKey                  bool
	Generate                             *bool
	Latency, TTFT                        time.Duration
	Detail                               UsageDetail
	AuthID, SessionID, APIKey            string
	RequestedAt                          time.Time
	Failed                               bool
	Failure                              struct{ StatusCode int }
}

type UsageDetail struct {
	InputTokens, OutputTokens, ReasoningTokens, TotalTokens int64
	CachedTokens, CacheReadTokens, CacheCreationTokens      int64
}
