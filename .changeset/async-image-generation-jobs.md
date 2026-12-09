---
"@phaseo/gateway-api": minor
---

Add asynchronous image generation jobs (Beta). `POST /v1/images/jobs` takes the same JSON body as `POST /v1/images/generations` and runs the same admission checks (authentication, validation, guardrails, pricing and balance). It routes only to providers that run image generation as their own job, submits the job there and returns `202` with a job ID and polling URL. `GET /v1/images/jobs/{id}` checks the job with its provider on each poll and returns `queued`, `in_progress`, `completed` (with the provider's images, usage and cost) or `failed` (with an error). A completed job is billed once. Models without such a provider, zero-data-retention requests, streaming and file-upload edits return `400`. GMI Cloud's HY Image 3.5 is the first supported model.
