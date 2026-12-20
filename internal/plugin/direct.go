package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const directBodyLimit = 4 << 20

var errDirectBase = errors.New("API 地址必须是公网 HTTPS 地址")

// IsGlobalUnicast also includes private, shared, documentation and transition networks.
var directIPv6 = netip.MustParsePrefix("2000::/3")
var directReserved = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("168.63.129.16/32"), netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"), netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"), netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"), netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"), netip.MustParsePrefix("3fff::/20"),
}

func directPublic(ip netip.Addr) bool {
	if ip.Zone() != "" {
		return false
	}
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || (ip.Is6() && !directIPv6.Contains(ip)) {
		return false
	}
	for _, block := range directReserved {
		if block.Contains(ip) {
			return false
		}
	}
	return true
}

func validateDirectBase(base string) error {
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" || strings.ContainsAny(base, "?#\\") || strings.HasSuffix(u.Host, ":") {
		return errDirectBase
	}
	if u.Port() != "" {
		if port, err := strconv.ParseUint(u.Port(), 10, 16); err != nil || port == 0 {
			return errDirectBase
		}
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if ip, err := netip.ParseAddr(host); err == nil {
		if !directPublic(ip) {
			return errDirectBase
		}
		return nil
	}
	if !strings.Contains(host, ".") || len(host) > 253 || strings.HasPrefix(u.Host, "[") {
		return errDirectBase
	}
	for _, suffix := range []string{"localhost", "local", "internal", "home.arpa", "metadata.google.com"} {
		if host == suffix || strings.HasSuffix(host, "."+suffix) {
			return errDirectBase
		}
	}
	for _, label := range strings.Split(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' || strings.Trim(label, "abcdefghijklmnopqrstuvwxyz0123456789-") != "" {
			return errDirectBase
		}
	}
	if strings.Trim(host[strings.LastIndexByte(host, '.')+1:], "0123456789") == "" {
		return errDirectBase
	}
	return nil
}

func directLocal(ip netip.Addr, local []net.Addr) bool {
	for _, addr := range local {
		if n, ok := addr.(*net.IPNet); ok && n.IP.Equal(net.IP(ip.AsSlice())) {
			return true
		}
	}
	return false
}

type directLookup func(context.Context, string, string) ([]netip.Addr, error)
type directDial func(context.Context, string, string) (net.Conn, error)

func directTransport(lookup directLookup, dial directDial) *http.Transport {
	return &http.Transport{
		DisableKeepAlives: true, MaxResponseHeaderBytes: 64 << 10, TLSHandshakeTimeout: 10 * time.Second,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, errDirectBase
			}
			ips, err := lookup(ctx, "ip", host)
			if err != nil || len(ips) == 0 {
				return nil, errors.New("API 域名解析失败")
			}
			local, err := net.InterfaceAddrs()
			if err != nil {
				return nil, errDirectBase
			}
			// Dial only validated literals, leaving the original hostname for TLS verification.
			for _, ip := range ips {
				if !directPublic(ip) || directLocal(ip, local) {
					return nil, errDirectBase
				}
			}
			for _, ip := range ips {
				conn, e := dial(ctx, network, net.JoinHostPort(ip.String(), port))
				if e == nil {
					return conn, nil
				}
				err = e
				if ctx.Err() != nil {
					break
				}
			}
			return nil, err
		},
	}
}

func askDirect(ctx context.Context, base, key, model, expected, effort, instructions, prompt string, maxOutput int, timeout time.Duration, attempts int, accept func(string) error) (modelResponse, int, error) {
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	transport := directTransport(net.DefaultResolver.LookupNetIP, dialer.DialContext)
	defer transport.CloseIdleConnections()
	return runDirect(ctx, transport, base, key, model, expected, effort, instructions, prompt, maxOutput, timeout, attempts, accept)
}

func runDirect(ctx context.Context, transport http.RoundTripper, base, key, model, expected, effort, instructions, prompt string, maxOutput int, timeout time.Duration, attempts int, accept func(string) error) (out modelResponse, sent int, err error) {
	if err = validateDirectBase(base); err != nil {
		return
	}
	if key == "" || strings.IndexFunc(key, func(r rune) bool { return r <= 32 || r >= 127 }) >= 0 {
		return out, 0, errors.New("API 密钥无效")
	}
	expected = strings.ToLower(expected)
	endpoint := "/chat/completions"
	headers := make(http.Header)
	headers.Set("Content-Type", "application/json")
	body := map[string]any{"model": model, "stream": false}
	messages := []map[string]string{{"role": "user", "content": prompt}}
	switch {
	case strings.HasPrefix(expected, "gpt"):
		endpoint = "/responses"
		body, headers = probeTurn(model, effort, prompt, maxOutput, "")
		if instructions != "" {
			body["instructions"] = instructions
		}
	case strings.HasPrefix(expected, "claude"):
		endpoint = "/messages"
		headers.Set("Anthropic-Version", "2023-06-01")
		headers.Set("X-Api-Key", key)
		if maxOutput <= 0 {
			maxOutput = 6000
		}
		body["messages"], body["max_tokens"] = messages, maxOutput
		if instructions != "" {
			body["system"] = instructions
		}
	default:
		if instructions != "" {
			messages = append([]map[string]string{{"role": "system", "content": instructions}}, messages...)
		}
		body["messages"] = messages
		if maxOutput > 0 {
			body["max_tokens"] = maxOutput
		}
	}
	if endpoint != "/messages" {
		headers.Set("Authorization", "Bearer "+key)
	}
	payload, _ := json.Marshal(body)
	if timeout <= 0 {
		timeout = challengeTimeout
	}
	timeout = min(timeout, answerTimeout)
	for delay := retryDelay; ; delay = min(2*delay, 30*time.Second) {
		if err = ctx.Err(); err != nil {
			return
		}
		attempt, cancel := context.WithTimeout(ctx, timeout)
		req, e := http.NewRequestWithContext(attempt, http.MethodPost, strings.TrimRight(base, "/")+endpoint, bytes.NewReader(payload))
		if e != nil {
			cancel()
			return out, sent, errDirectBase
		}
		req.Header = headers.Clone()
		sent++
		response, e := directRoundTrip(transport, req, endpoint)
		if attempt.Err() != nil {
			e = retryableError{attempt.Err()}
		}
		cancel()
		out.add(response.usage)
		if !response.metered {
			out.Unmetered++
		}
		out.Answer = ""
		if err = ctx.Err(); err != nil {
			return
		}
		err = e
		if err == nil {
			if strings.Contains(response.text.String(), key) {
				return out, sent, errors.New("API 返回了敏感信息")
			}
			out.Answer = response.text.String()
			if accept != nil && accept(out.Answer) != nil {
				err = retryableError{errors.New("模型回答未通过校验")}
			}
		}
		if ctx.Err() != nil {
			return out, sent, ctx.Err()
		}
		if sent >= attempts || !errors.As(err, new(retryableError)) {
			return
		}
		select {
		case <-ctx.Done():
			return out, sent, ctx.Err()
		case <-time.After(delay):
		}
	}
}

func directRoundTrip(transport http.RoundTripper, req *http.Request, endpoint string) (result directResult, err error) {
	// RoundTrip never follows redirects. Upstream errors and bodies may echo authentication headers.
	resp, err := transport.RoundTrip(req)
	if err != nil {
		if errors.Is(err, errDirectBase) {
			return result, errDirectBase
		}
		return result, retryableError{errors.New("API 连接失败")}
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if resp.StatusCode >= 400 {
			var report struct {
				Usage directUsage `json:"usage"`
			}
			if json.NewDecoder(io.LimitReader(resp.Body, directBodyLimit)).Decode(&report) == nil {
				result.record(report.Usage)
			}
		}
		err = fmt.Errorf("API 返回 HTTP %d", resp.StatusCode)
		if resp.StatusCode == 408 || resp.StatusCode == 429 || resp.StatusCode >= 500 {
			err = retryableError{err}
		}
		return result, err
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, directBodyLimit+1))
	if len(raw) > directBodyLimit {
		return result, errors.New("API 响应过大")
	}
	ok := result.parse(bytes.TrimSpace(raw), endpoint)
	if err != nil || !ok || strings.TrimSpace(result.text.String()) == "" {
		return result, retryableError{errors.New("API 未返回完整文本回答")}
	}
	return result, nil
}

type directResult struct {
	usage
	metered bool
	text    bytes.Buffer
}

type directUsage struct {
	Input      *int64 `json:"input_tokens"`
	Output     *int64 `json:"output_tokens"`
	CacheRead  int64  `json:"cache_read_input_tokens"`
	CacheWrite int64  `json:"cache_creation_input_tokens"`
	Prompt     *int64 `json:"prompt_tokens"`
	Completion *int64 `json:"completion_tokens"`
	Details    struct {
		Reasoning int64 `json:"reasoning_tokens"`
	} `json:"output_tokens_details"`
	ChatDetails struct {
		Reasoning int64 `json:"reasoning_tokens"`
	} `json:"completion_tokens_details"`
}

// Messages reports input at message_start and cumulative output at message_delta.
func (r *directResult) record(u directUsage) {
	if u.Input != nil {
		r.InputTokens = *u.Input + u.CacheRead + u.CacheWrite
		r.metered = true
	}
	if u.Output != nil {
		r.OutputTokens = *u.Output
		r.ReasoningTokens = u.Details.Reasoning
		r.metered = true
	}
	if u.Prompt != nil {
		r.InputTokens = *u.Prompt
		r.metered = true
	}
	if u.Completion != nil {
		r.OutputTokens = *u.Completion
		r.ReasoningTokens = u.ChatDetails.Reasoning
		r.metered = true
	}
}

type directFrame struct {
	Type     string          `json:"type"`
	Error    json.RawMessage `json:"error"`
	Usage    directUsage     `json:"usage"`
	Response json.RawMessage `json:"response"`
	Item     responseItem    `json:"item"`
	Message  struct {
		Usage directUsage `json:"usage"`
	} `json:"message"`
	Stop    string                        `json:"stop_reason"`
	Content []struct{ Type, Text string } `json:"content"`
	Delta   json.RawMessage               `json:"delta"`
	Choices []struct {
		Index          int    `json:"index"`
		Finish         string `json:"finish_reason"`
		Message, Delta struct {
			Content string `json:"content"`
		}
	} `json:"choices"`
}

func (r *directResult) parse(raw []byte, endpoint string) bool {
	stream := !bytes.HasPrefix(raw, []byte("{"))
	complete, stopped := false, false
	var items []responseItem
	for len(raw) > 0 {
		data := raw
		raw = nil
		if stream {
			data, raw, _ = bytes.Cut(data, []byte("\n"))
			var ok bool
			data, ok = bytes.CutPrefix(bytes.TrimSpace(data), []byte("data:"))
			if !ok {
				continue
			}
			data = bytes.TrimSpace(data)
			if string(data) == "[DONE]" {
				break
			}
		}
		var f directFrame
		if json.Unmarshal(data, &f) != nil {
			return false
		}
		r.record(f.Usage)
		if f.Type == "error" || (len(f.Error) > 0 && string(f.Error) != "null") {
			return false
		}
		switch endpoint {
		case "/responses":
			if stream {
				switch f.Type {
				case "response.output_item.done":
					items = append(items, f.Item)
					continue
				case "response.output_text.delta":
					var delta string
					if json.Unmarshal(f.Delta, &delta) != nil {
						return false
					}
					r.text.WriteString(delta)
					continue
				case "response.completed", "response.failed", "response.incomplete":
					data = f.Response
				default:
					continue
				}
			}
			var final responseBody
			if json.Unmarshal(data, &final) != nil {
				return false
			}
			if stream {
				var report struct {
					Usage directUsage `json:"usage"`
				}
				if json.Unmarshal(data, &report) != nil {
					return false
				}
				r.record(report.Usage)
				if f.Type != "response.completed" {
					return false
				}
			}
			if !final.completed() {
				return false
			}
			if len(final.Output) == 0 {
				final.Output = items
			}
			if answer, err := answerOf(final); err == nil {
				r.text.Reset()
				r.text.WriteString(answer.Answer)
			}
			return true
		case "/messages":
			if !stream {
				for _, part := range f.Content {
					if part.Type == "text" {
						r.text.WriteString(part.Text)
					}
				}
				return f.Stop == "" || f.Stop == "end_turn" || f.Stop == "stop_sequence"
			}
			switch f.Type {
			case "message_start":
				r.record(f.Message.Usage)
			case "content_block_delta", "message_delta":
				var delta struct {
					Type, Text string
					Stop       string `json:"stop_reason"`
				}
				if json.Unmarshal(f.Delta, &delta) != nil {
					return false
				}
				if delta.Type == "text_delta" {
					r.text.WriteString(delta.Text)
				}
				if delta.Stop != "" && delta.Stop != "end_turn" && delta.Stop != "stop_sequence" {
					return false
				}
			case "message_stop":
				complete = true
			}
		default:
			for _, c := range f.Choices {
				if c.Index != 0 {
					continue
				}
				if stream {
					r.text.WriteString(c.Delta.Content)
				} else {
					r.text.WriteString(c.Message.Content)
				}
				if c.Finish != "" {
					stopped = c.Finish != "stop"
					complete = true
				} else if !stream {
					complete = true
				}
			}
		}
	}
	return complete && !stopped
}
