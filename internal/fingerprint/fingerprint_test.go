package fingerprint

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The upstream SDK conformance cases (sdk/conformance/analyze.json) were scored with the same bank.
func TestUpstreamConformance(t *testing.T) {
	raw, err := os.ReadFile("testdata/conformance-analyze.json")
	if err != nil {
		t.Fatal(err)
	}
	var suite struct {
		Data struct {
			BuiltAt string `json:"built_at"`
		} `json:"data"`
		Cases []struct {
			Name    string `json:"name"`
			Strict  bool   `json:"strict"`
			Outputs []struct {
				Text          string `json:"text"`
				ExpectedCount int    `json:"expected_count"`
			} `json:"outputs"`
			Expected struct {
				Decision   string   `json:"decision"`
				Prediction string   `json:"prediction"`
				Used       int      `json:"used_outputs"`
				Prob       *float64 `json:"probability"`
				Results    []struct {
					Model string  `json:"model"`
					Score float64 `json:"score"`
				} `json:"results"`
			} `json:"expected"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &suite); err != nil {
		t.Fatal(err)
	}
	if suite.Data.BuiltAt != BankBuiltAt {
		t.Fatalf("conformance bank %s, bundled bank %s", suite.Data.BuiltAt, BankBuiltAt)
	}
	for _, tc := range suite.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			if len(tc.Outputs) == 0 || len(tc.Outputs) > ChallengeCount {
				t.Skip("outside the 1–3 reply range the plugin scores")
			}
			replies := make([]Reply, len(tc.Outputs))
			for i, o := range tc.Outputs {
				replies[i] = Prepare(o.Text, o.ExpectedCount)
			}
			a, err := analyze(replies, tc.Strict)
			if err != nil {
				t.Fatal(err)
			}
			if a.Decision != tc.Expected.Decision || a.Prediction != tc.Expected.Prediction || a.UsedOutputs != tc.Expected.Used {
				t.Fatalf("got %s/%s/%d, want %s/%s/%d", a.Decision, a.Prediction, a.UsedOutputs, tc.Expected.Decision, tc.Expected.Prediction, tc.Expected.Used)
			}
			if len(a.Results) != len(tc.Expected.Results) {
				t.Fatalf("results %d, want %d", len(a.Results), len(tc.Expected.Results))
			}
			for i, r := range tc.Expected.Results {
				if a.Results[i].Model != r.Model || math.Abs(a.Results[i].Score-r.Score) > 1e-9 {
					t.Fatalf("rank %d = %s %.12g, want %s %.12g", i+1, a.Results[i].Model, a.Results[i].Score, r.Model, r.Score)
				}
			}
			// Valid() must agree with the SDK's acceptance of each reply.
			for i, d := range a.Diagnostics {
				if replies[i].Valid() != d.Accepted {
					t.Fatalf("reply %d valid=%t, SDK accepted=%t (parsed %d, minimum %d)", i, replies[i].Valid(), d.Accepted, d.ParsedNumbers, d.MinimumNumbers)
				}
			}
		})
	}
}

var replayCounts = []int{322, 296, 307}

func replay(t *testing.T, pattern string) []Verdict {
	t.Helper()
	files, _ := filepath.Glob(filepath.Join("testdata", "replay", pattern))
	if len(files) == 0 {
		t.Fatalf("no replay files for %s", pattern)
	}
	var out []Verdict
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		// File names end in -<prompt index 1..3>.txt; the prompt index fixes the requested count.
		var idx int
		base := strings.TrimSuffix(filepath.Base(f), ".txt")
		fmt.Sscanf(base[strings.LastIndex(base, "-")+1:], "%d", &idx)
		v := Judge(Prepare(string(raw), replayCounts[idx-1]), "gpt-6-astra")
		t.Logf("%s: %s", filepath.Base(f), v)
		out = append(out, v)
	}
	return out
}

func count(vs []Verdict, kind string) (n int) {
	for _, v := range vs {
		if v.Kind == kind {
			n++
		}
	}
	return
}

// 12-11 official gpt-6-astra via OpenRouter (provider locked to OpenAI): all nine replies are 6A.
func TestReplayOfficial6A(t *testing.T) {
	vs := replay(t, "official-6a-*.txt")
	if len(vs) != 9 || count(vs, "match") != 9 {
		t.Fatalf("official 6A: %d/%d match", count(vs, "match"), len(vs))
	}
}

// 12-11 official gpt-6-luna: every valid reply is attributed to Luna, none to 6A.
func TestReplayOfficialLuna(t *testing.T) {
	vs := replay(t, "official-luna-*.txt")
	for _, v := range vs {
		if v.Kind == "match" || (v.Kind != "invalid" && v.Top != "gpt-6-luna") {
			t.Fatalf("official Luna reply judged %s", v)
		}
	}
}

// 12-11 noon round on a mixing AIHub group: one 6A reply, two Luna replies.
func TestReplayMixedGroupNoon(t *testing.T) {
	vs := replay(t, "mixed-noon-*.txt")
	luna := 0
	for _, v := range vs {
		if v.Kind == "other" && strings.Contains(v.Top, "luna") {
			luna++
		}
	}
	if len(vs) != 3 || count(vs, "match") != 1 || luna != 2 {
		t.Fatalf("mixed noon round: %d match, %d Luna of %d", count(vs, "match"), luna, len(vs))
	}
}

func TestChallengesCarryLanguage(t *testing.T) {
	seen := map[string]bool{}
	for range 40 {
		for _, c := range Challenges() {
			if c.Language == "" || c.ExpectedCount < 292 || c.ExpectedCount > 332 || c.Prompt == "" {
				t.Fatalf("challenge %+v", c)
			}
			seen[c.Language] = true
		}
	}
	if len(seen) < 5 {
		t.Fatalf("only %d languages in 120 challenges", len(seen))
	}
}

func TestBankLoads(t *testing.T) {
	if err := Ready(); err != nil {
		t.Fatal(err)
	}
	if !Known("gpt-6-astra") || !Known("gpt-6-luna") || !Known("gpt-6.2-astra") {
		t.Fatal("bank lacks a GPT-6 model")
	}
}
