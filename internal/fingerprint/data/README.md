# LM Fingerprint Detector data

Scoring uses the lmfpd Go SDK (`github.com/Ikaleio/dubias/sdk/go`, pinned in go.mod) with the reference
bank built 2026-12-22T07:32:45.044Z (includes xhigh and max Astra/Sol samples), taken from [Ikaleio/dubias at fec1f13](https://github.com/Ikaleio/dubias/tree/fec1f13a4a747eddbe6b787dd07d4d70a6eb5c08)
under the MIT license (`LICENSE`).

- `shared_detector.bin`: the detector, unchanged.
- `bank.json`: the scoring fields of `data/unified_bank.json` (built_at and the model list).
- `templates.json`: the SDK challenge templates, used only to label a challenge's language.

Update `bank.json`, `shared_detector.bin` and `../testdata/conformance-analyze.json` from the same upstream revision. Use the matching Go SDK and its templates. Run `go test ./internal/fingerprint` and replay saved replies before deploying.
