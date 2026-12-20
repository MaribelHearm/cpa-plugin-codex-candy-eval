package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"testing"
	"time"
)

const directTestKey = "sk-stub-only-secret"
const directTestBase = "https://api.example.org/v1/"

type directStub func(*http.Request) (*http.Response, error)

func (s directStub) RoundTrip(r *http.Request) (*http.Response, error) { return s(r) }
func directReply(code int, body string) (*http.Response, error) {
	return &http.Response{StatusCode: code, Header: http.Header{"Location": {"https://127.0.0.1/"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestDirectBase(t *testing.T) {
	for _, base := range []string{"", "http://example.org/v1", "https://user:pass@example.org", "https://example.org?a", "https://example.org#x", "https://example.org:99999", "https://localhost.", "https://x.localhost", "https://metadata.google.internal", "https://127.1", "https://2130706433", "https://127.0.0.1", "https://10.0.0.1", "https://172.16.0.1", "https://192.168.1.2", "https://100.100.100.200", "https://169.254.169.254", "https://168.63.129.16", "https://0.0.0.0", "https://198.18.0.1", "https://[::1]", "https://[::ffff:127.0.0.1]", "https://[64:ff9b::a00:1]", "https://[fc00::1]", "https://[fe80::1%25eth0]", "https://[2002:7f00:1::]"} {
		if validateDirectBase(base) == nil {
			t.Errorf("accepted %s", base)
		}
	}
	for _, base := range []string{directTestBase, "https://aihub.dog/v1", "https://8.8.8.8:8443/v1", "https://[2606:4700:4700::1111]"} {
		if err := validateDirectBase(base); err != nil {
			t.Errorf("%s: %v", base, err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, n, err := askDirect(ctx, directTestBase, directTestKey, "alias", "gpt", "", "", "", 0, 0, 1, nil); err != context.Canceled || n != 0 {
		t.Fatalf("%d %v", n, err)
	}
}

func TestDirectPinnedDNS(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "http://localhost:8080")
	public := netip.MustParseAddr("8.8.8.8")
	private := netip.MustParseAddr("169.254.169.254")
	answers := [][]netip.Addr{{public}, {private}, {public, private}}
	calls := 0
	tr := directTransport(func(_ context.Context, network, host string) ([]netip.Addr, error) {
		if host != "api.example.org" || network != "ip" {
			t.Fatal(host)
		}
		ips := answers[0]
		answers = answers[1:]
		return ips, nil
	}, func(_ context.Context, network, addr string) (net.Conn, error) {
		calls++
		if addr != "8.8.8.8:443" {
			t.Fatal(addr)
		}
		return nil, io.EOF
	})
	if tr.Proxy != nil || tr.TLSClientConfig != nil {
		t.Fatal("unexpected proxy or TLS override")
	}
	for _, want := range []error{io.EOF, errDirectBase, errDirectBase} {
		if _, err := tr.DialContext(context.Background(), "tcp", "api.example.org:443"); err != want {
			t.Fatal(err)
		}
	}
	if calls != 1 {
		t.Fatal(calls)
	}
}

func TestDirectProtocols(t *testing.T) {
	const final = `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"hello"}]}],"usage":{"input_tokens":7,"output_tokens":3,"output_tokens_details":{"reasoning_tokens":2}}}`
	for _, tc := range []struct {
		expected, path, reply string
		reasoning             int64
	}{
		{"gpt-6", "responses", final, 2},
		{"gpt-6", "responses", "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":" + final + "}\n\n", 2},
		{"claude-opus", "messages", `{"content":[{"type":"thinking","text":"skip"},{"type":"text","text":"hello"}],"usage":{"input_tokens":4,"cache_read_input_tokens":2,"cache_creation_input_tokens":1,"output_tokens":3}}`, 0},
		{"claude-opus", "messages", `data: {"type":"message_start","message":{"usage":{"input_tokens":7,"output_tokens":1}}}
data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hello"}}
data: {"type":"message_delta","usage":{"output_tokens":3},"delta":{"stop_reason":"end_turn"}}
data: {"type":"message_stop"}`, 0},
		{"gemini", "chat/completions", `{"choices":[{"message":{"content":"hello"}}],"usage":{"prompt_tokens":7,"completion_tokens":3,"completion_tokens_details":{"reasoning_tokens":2}}}`, 2},
		{"gemini", "chat/completions", `data: {"choices":[{"delta":{"content":"hel"}}]}
data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}
data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3}}
data: [DONE]`, 0},
	} {
		t.Run(tc.path, func(t *testing.T) {
			stub := directStub(func(r *http.Request) (*http.Response, error) {
				if r.Method != "POST" || r.URL.String() != directTestBase+tc.path {
					t.Fatal(r.URL)
				}
				raw, _ := io.ReadAll(r.Body)
				var body map[string]any
				if json.Unmarshal(raw, &body) != nil || body["model"] != "alias" || strings.Contains(string(raw), directTestKey) || !strings.Contains(string(raw), "question") {
					t.Fatal("bad request")
				}
				for name := range r.Header {
					switch name {
					case "Content-Type", "Accept", "User-Agent", "Session_id", "Authorization", "X-Api-Key", "Anthropic-Version":
					default:
						t.Fatal(name)
					}
				}
				if tc.path == "messages" {
					if r.Header.Get("Authorization") != "" || r.Header.Get("X-Api-Key") != directTestKey || r.Header.Get("Anthropic-Version") != "2023-06-01" || body["system"] != "rules" {
						t.Fatal("messages headers or system")
					}
				} else if r.Header.Get("Authorization") != "Bearer "+directTestKey || r.Header.Get("X-Api-Key") != "" {
					t.Fatal("authorization")
				}
				if tc.path == "responses" {
					if body["instructions"] != "rules" || body["stream"] != true || body["store"] != false || body["max_output_tokens"] != 42.0 || body["reasoning"].(map[string]any)["effort"] != "high" {
						t.Fatal(body)
					}
				} else if body["max_tokens"] != 42.0 || !strings.Contains(string(raw), "rules") {
					t.Fatal(body)
				}
				return directReply(200, tc.reply)
			})
			out, n, err := runDirect(t.Context(), stub, directTestBase, directTestKey, "alias", tc.expected, "high", "rules", "question", 42, time.Second, 1, nil)
			if err != nil || n != 1 || out.Answer != "hello" || out.usage != (usage{7, 3, tc.reasoning}) || out.Unmetered != 0 {
				t.Fatalf("%+v %d %v", out, n, err)
			}
		})
	}
}

func TestDirectLocalInterface(t *testing.T) {
	local := []net.Addr{&net.IPNet{IP: net.ParseIP("8.8.8.8"), Mask: net.CIDRMask(24, 32)}}
	if !directLocal(netip.MustParseAddr("8.8.8.8"), local) || directLocal(netip.MustParseAddr("8.8.8.9"), local) {
		t.Fatal("incorrect local address check")
	}
}

func TestDirectFailedUsage(t *testing.T) {
	stub := directStub(func(*http.Request) (*http.Response, error) {
		return directReply(400, `{"error":"`+directTestKey+`","usage":{"input_tokens":3,"output_tokens":0}}`)
	})
	out, n, err := runDirect(t.Context(), stub, directTestBase, directTestKey, "alias", "gpt", "", "", "q", 0, time.Second, 3, nil)
	if err == nil || strings.Contains(err.Error(), directTestKey) || n != 1 || out.InputTokens != 3 || out.Unmetered != 0 {
		t.Fatalf("%+v %d %v", out, n, err)
	}
}

func TestDirectRetry(t *testing.T) {
	setupTest(t)
	calls, accepted := 0, 0
	stub := directStub(func(r *http.Request) (*http.Response, error) {
		calls++
		switch calls {
		case 1:
			return directReply(429, directTestKey)
		case 2:
			return directReply(200, `{"status":"incomplete","usage":{"input_tokens":2,"output_tokens":3}}`)
		case 3:
			return directReply(200, `{"status":"completed","output":[{"type":"message","content":[{"type":"text","text":"bad"}]}],"usage":{"input_tokens":4,"output_tokens":1}}`)
		default:
			return directReply(200, `{"status":"completed","output":[{"type":"message","content":[{"type":"text","text":"good"}]}]}`)
		}
	})
	out, n, err := runDirect(t.Context(), stub, directTestBase, directTestKey, "alias", "gpt", "", "", "q", 0, time.Second, 4, func(s string) error {
		accepted++
		if s == "bad" {
			return errors.New(directTestKey)
		}
		return nil
	})
	if err != nil || n != 4 || calls != 4 || accepted != 2 || out.Answer != "good" || out.Unmetered != 2 || out.usage != (usage{6, 4, 0}) {
		t.Fatalf("%+v %d %v", out, n, err)
	}
}

func TestDirectFailures(t *testing.T) {
	for _, tc := range []struct {
		code int
		body string
	}{
		{302, ""}, {401, directTestKey}, {200, strings.Repeat("a", directBodyLimit+1)}, {200, `{"choices":[{"message":{"content":"` + directTestKey + `"}}]}`}, {200, "data: {\"choices\":[{\"delta\":{\"content\":\"sk-stub-\"}}]}\ndata: {\"choices\":[{\"delta\":{\"content\":\"only-secret\"},\"finish_reason\":\"stop\"}]}"},
	} {
		calls := 0
		stub := directStub(func(*http.Request) (*http.Response, error) { calls++; return directReply(tc.code, tc.body) })
		out, n, err := runDirect(t.Context(), stub, directTestBase, directTestKey, "alias", "other", "", "", "q", 0, time.Second, 3, func(string) error { t.Fatal("unsafe answer"); return nil })
		if err == nil || strings.Contains(err.Error(), directTestKey) || calls != 1 || n != 1 || out.Answer != "" || out.Unmetered != 1 {
			t.Fatalf("status %d: %+v %v", tc.code, out, err)
		}
	}
}

func TestDirectCancellation(t *testing.T) {
	setupTest(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	calls := 0
	stub := directStub(func(r *http.Request) (*http.Response, error) {
		calls++
		if calls == 2 {
			cancel()
		}
		<-r.Context().Done()
		return nil, fmt.Errorf("failure %s", directTestKey)
	})
	out, n, err := runDirect(ctx, stub, directTestBase, directTestKey, "alias", "other", "", "", "q", 0, 50*time.Millisecond, 3, nil)
	if err != context.Canceled || n != 2 || out.Unmetered != 2 {
		t.Fatalf("%+v %d %v", out, n, err)
	}
}
