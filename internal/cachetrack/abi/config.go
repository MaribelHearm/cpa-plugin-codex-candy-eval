package abi

import (
	"net/http"
	"net/url"
)

type PluginConfig struct {
	Enabled          bool   `yaml:"cache_enabled"`
	TraceEnabled     bool   `yaml:"trace_enabled"`
	RetentionDays    int    `yaml:"retention_days"`
	MaxDiskMB        int    `yaml:"max_disk_mb"`
	MaxMessageHashes int    `yaml:"max_message_hashes"`
	DataDir          string `yaml:"data_dir"`
}

func DefaultPluginConfig() PluginConfig {
	return PluginConfig{TraceEnabled: true, RetentionDays: 14, MaxDiskMB: 200, MaxMessageHashes: 512, DataDir: ".cache_tracker_data"}
}

type ManagementRequest struct {
	Method, Path string
	Query        url.Values
	Body         []byte
}
type ManagementResponse struct {
	StatusCode int
	Headers    http.Header
	Body       []byte
}
