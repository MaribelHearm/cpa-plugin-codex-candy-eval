# LM Fingerprint Detector data

Scoring uses the lmfpd Go SDK (`github.com/Ikaleio/dubias/sdk/go`, pinned in go.mod) with the reference
bank built 2026-12-08T16:48:54.050Z, taken from [Ikaleio/dubias at 6913114](https://github.com/Ikaleio/dubias/tree/691311484314)
under the MIT license (`LICENSE`).

- `shared_detector.bin`: the detector, unchanged.
- `bank.json`: the scoring fields of `data/unified_bank.json` (built_at and the model list).
- `templates.json`: the SDK challenge templates, used only to label a challenge's language.

To update the bank, replace `bank.json` and `shared_detector.bin` from the same build; the SDK refuses a
pair that does not match.
