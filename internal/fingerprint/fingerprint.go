// Package fingerprint attributes replies to a model with the lmfpd Go SDK
// (github.com/Ikaleio/dubias/sdk/go) and its reference bank, both bundled in the plugin so scoring needs
// no network. Replace data/bank.json and data/shared_detector.bin together to update the bank.
package fingerprint

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"

	lmfpd "github.com/Ikaleio/dubias/sdk/go"
)

//go:embed data/bank.json
var bankJSON []byte

//go:embed data/shared_detector.bin
var detectorFile []byte

//go:embed data/templates.json
var templatesJSON []byte

//go:embed data/LICENSE
var License string

type bankMetadata struct {
	BuiltAt string `json:"built_at"`
	Models  []struct {
		ID string `json:"id"`
	} `json:"models"`
}

var bank = func() bankMetadata {
	var bank bankMetadata
	if err := json.Unmarshal(bankJSON, &bank); err != nil || bank.BuiltAt == "" {
		panic("fingerprint: bundled bank has no built_at")
	}
	return bank
}()

// BankBuiltAt identifies the reference bank build, e.g. 2026-12-08T16:48:54.050Z.
var BankBuiltAt = bank.BuiltAt

// ModelIDs lists the candidates in the bundled bank, independent of the CPA model catalog.
func ModelIDs() []string {
	ids := make([]string, len(bank.Models))
	for i, m := range bank.Models {
		ids[i] = m.ID
	}
	return ids
}

// Revision is stored with every record so results stay tied to the bank that scored them.
var Revision = "lmfpd-bank " + BankBuiltAt

// ChallengeCount is the number of replies one calibrated attribution uses.
const ChallengeCount = 3

// CloseMargin: when another model outranks the expected one by less than this score, the reply is
// reported as too close to call rather than as a different model (the threshold used in the 12-11 runs).
const CloseMargin = 0.3

var loadDetector = sync.OnceValues(func() (*lmfpd.Detector, error) {
	dir, err := os.MkdirTemp("", "candy-eval-lmfpd-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	if err := os.WriteFile(filepath.Join(dir, "unified_bank.json"), bankJSON, 0o600); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(dir, "shared_detector.bin"), detectorFile, 0o600); err != nil {
		return nil, err
	}
	// A single non-URL source is read as a local directory: no cache file, no network.
	return lmfpd.Load(context.Background(), lmfpd.LoadOptions{Sources: []string{dir}})
})

// Ready loads the bundled bank, reporting an error if it does not match its detector.
func Ready() error {
	_, err := loadDetector()
	return err
}

type Challenge struct {
	ID            string `json:"id,omitempty"`
	Language      string `json:"language,omitempty"`
	Instructions  string `json:"instructions,omitempty"`
	Prompt        string `json:"prompt"`
	ExpectedCount int    `json:"expected_count"`
}

// Challenges returns ChallengeCount fresh random challenges, each in a randomly chosen language.
func Challenges() [ChallengeCount]Challenge {
	generated, err := lmfpd.GenerateChallenges(ChallengeCount)
	if err != nil {
		panic(err)
	}
	var out [ChallengeCount]Challenge
	for i, c := range generated {
		out[i] = Challenge{ID: c.ID, Language: Language(c.Prompt), Prompt: c.Prompt, ExpectedCount: c.ExpectedCount}
	}
	return out
}

var languageStarts = func() []struct{ id, start string } {
	var t struct {
		Languages []struct {
			ID       string   `json:"id"`
			Openings []string `json:"openings"`
		} `json:"languages"`
	}
	if err := json.Unmarshal(templatesJSON, &t); err != nil {
		panic(err)
	}
	var out []struct{ id, start string }
	for _, l := range t.Languages {
		for _, o := range l.Openings {
			out = append(out, struct{ id, start string }{l.ID, o})
		}
	}
	return out
}()

// Language returns the template language of a generated challenge prompt (zh, en, ja, …), or "" if unknown.
func Language(prompt string) string {
	for _, l := range languageStarts {
		if strings.HasPrefix(prompt, l.start) {
			return l.id
		}
	}
	return ""
}

// Reply is one answer prepared for scoring.
type Reply struct {
	Text     string
	expected int
	count    int
	minimum  int
}

func (r Reply) Count() int  { return r.count }
func (r Reply) Valid() bool { return r.count > 0 && r.count >= r.minimum }

func Prepare(text string, expected int) Reply {
	count := min(len(lmfpd.ParseNumbers(text)), expected)
	return Reply{Text: text, expected: expected, count: count, minimum: max(80, int(math.Ceil(float64(expected)*0.55)))}
}

type Diagnostic struct {
	Index   int  `json:"index"`
	Parsed  int  `json:"parsed_numbers"`
	Minimum int  `json:"minimum_numbers"`
	Valid   bool `json:"accepted"`
}

type Sequence struct {
	Autocorrelation float64 `json:"autocorrelation"`
	SmallStepShare  float64 `json:"small_step_share"`
	ModelLike       bool    `json:"model_like"`
}

type Candidate struct {
	Model       string   `json:"model"`
	DisplayName string   `json:"display_name"`
	Family      string   `json:"family"`
	FamilyName  string   `json:"family_name"`
	Probability *float64 `json:"probability"`
	Score       float64  `json:"score"`
}

type Attribution struct {
	Decision         string       `json:"decision,omitempty"`
	Prediction       string       `json:"prediction"`
	PredictionName   string       `json:"prediction_name,omitempty"`
	Probability      *float64     `json:"probability"`
	Used             int          `json:"used_outputs"`
	FamilyPrediction string       `json:"family_prediction_name"`
	Sequence         *Sequence    `json:"sequence,omitempty"`
	Results          []Candidate  `json:"results"`
	Diagnostics      []Diagnostic `json:"diagnostics"`
	BankBuiltAt      string       `json:"bank_built_at"`
}

func analyze(replies []Reply, strict bool) (*lmfpd.Analysis, error) {
	d, err := loadDetector()
	if err != nil {
		return nil, err
	}
	outputs := make([]lmfpd.Output, len(replies))
	for i, r := range replies {
		outputs[i] = lmfpd.Output{Text: r.Text, ExpectedCount: r.expected}
	}
	return d.Analyze(outputs, strict)
}

// Analyze scores up to ChallengeCount replies together. It returns nil when none of them contains enough
// valid numbers, or when the bank cannot be loaded.
func Analyze(replies []Reply) *Attribution {
	if len(replies) == 0 || len(replies) > ChallengeCount {
		return nil
	}
	a, err := analyze(replies, false)
	if err != nil || a == nil || a.UsedOutputs == 0 {
		return nil
	}
	r := &Attribution{Decision: a.Decision, Prediction: a.Prediction, PredictionName: a.PredictionName,
		Probability: a.Probability, Used: a.UsedOutputs, FamilyPrediction: a.FamilyPredictionName, BankBuiltAt: BankBuiltAt}
	if r.Decision == "scored" {
		r.Decision = ""
	}
	if a.Sequence != nil {
		r.Sequence = &Sequence{a.Sequence.Autocorrelation, a.Sequence.SmallStepShare, a.Sequence.ModelLike}
	}
	for _, c := range a.Results {
		r.Results = append(r.Results, Candidate{c.Model, c.DisplayName, c.Family, c.FamilyName, c.Probability, c.Score})
	}
	for _, d := range a.Diagnostics {
		r.Diagnostics = append(r.Diagnostics, Diagnostic{d.Index, d.ParsedNumbers, d.MinimumNumbers, d.Accepted})
	}
	return r
}

// Verdict is the attribution of a single reply against the model that was requested.
type Verdict struct {
	// Kind is match (expected model ranks first), close (another model leads by less than CloseMargin),
	// other (another model leads clearly), not_model (the numbers do not look model-made) or invalid.
	Kind     string  `json:"kind"`
	Top      string  `json:"top,omitempty"`
	TopName  string  `json:"top_name,omitempty"`
	TopScore float64 `json:"top_score,omitempty"`
	// Margin is the top score minus the expected model's score; 0 for a match.
	Margin       float64 `json:"margin"`
	ExpectedRank int     `json:"expected_rank,omitempty"`
	Error        string  `json:"error,omitempty"`
}

// Judge scores one reply alone. Each reply is judged separately because a channel may switch models
// between requests; expected is the reference-bank model id the request asked for.
func Judge(reply Reply, expected string) Verdict {
	if !reply.Valid() {
		return Verdict{Kind: "invalid"}
	}
	a, err := analyze([]Reply{reply}, false)
	if err != nil {
		return Verdict{Kind: "invalid", Error: err.Error()}
	}
	if a == nil || a.UsedOutputs == 0 {
		return Verdict{Kind: "invalid"}
	}
	if a.Decision == "not_model" || len(a.Results) == 0 {
		return Verdict{Kind: "not_model"}
	}
	top := a.Results[0]
	v := Verdict{Top: top.Model, TopName: top.DisplayName, TopScore: top.Score}
	expectedScore, found := math.NaN(), false
	for i, c := range a.Results {
		if c.Model == expected {
			v.ExpectedRank, expectedScore, found = i+1, c.Score, true
			break
		}
	}
	switch {
	case top.Model == expected:
		v.Kind = "match"
	case found && top.Score-expectedScore < CloseMargin:
		v.Kind, v.Margin = "close", top.Score-expectedScore
	default:
		v.Kind = "other"
		if found {
			v.Margin = top.Score - expectedScore
		}
	}
	return v
}

// Known reports whether the bundled bank holds a model id, so callers can tell a model the bank cannot
// judge from a mismatch.
func Known(model string) bool {
	for _, m := range bank.Models {
		if m.ID == model {
			return true
		}
	}
	return false
}

func (v Verdict) String() string {
	switch v.Kind {
	case "match":
		return "match"
	case "close":
		return fmt.Sprintf("close to %s (%.3f)", v.TopName, v.Margin)
	case "other":
		return "other: " + v.TopName
	}
	return v.Kind
}
