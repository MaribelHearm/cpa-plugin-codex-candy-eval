# LM Fingerprint Detector data

Scoring uses the lmfpd Go SDK (`github.com/Ikaleio/dubias/sdk/go`, pinned in go.mod) with the reference
bank built 2026-12-14T11:57:33.071Z (adds gpt-6.3-astra), taken from [Ikaleio/dubias at 6140828](https://github.com/Ikaleio/dubias/tree/6140828b5d28)
under the MIT license (`LICENSE`).

- `shared_detector.bin`: the detector, unchanged.
- `bank.json`: the scoring fields of `data/unified_bank.json` (built_at and the model list).
- `templates.json`: the SDK challenge templates, used only to label a challenge's language.

To update the bank, replace `bank.json` and `shared_detector.bin` from the same build; the SDK refuses a
pair that does not match.
