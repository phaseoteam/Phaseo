---
"@phaseo/gateway-api": minor
---

Add Subquadratic (SubQ) as a provider. SubQ Snap answers `noul`, `choice` and `score` questions on `/v1/decisions` through SubQ's System One endpoint, with up to 16 inline PNG, JPEG or WebP images (4 MiB each, 8 MiB in all). SubQ Savant runs on the chat endpoints through SubQ's Chat Completions: it always reasons, so reasoning effort maps to low, high or max and turning reasoning off returns `400`, and temperature must be omitted or `1`. Requests SubQ would reject are refused before they reach it. The key comes from the bundled provider keys, and the model watcher lists SubQ's models.
