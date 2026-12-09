---
"@phaseo/sdk": minor
"@phaseo/py-sdk": minor
"@phaseo/go-sdk": minor
"@phaseo/csharp-sdk": minor
"@phaseo/php-sdk": minor
"@phaseo/ruby-sdk": minor
"@phaseo/java-sdk": minor
"@phaseo/cpp-sdk": minor
"@phaseo/rust-sdk": minor
"@phaseo/docs": patch
---

Add `createImageJob` (`POST /images/jobs`) and `getImageJob` (`GET /images/jobs/{job_id}`) with the `ImageJob` model (Beta), for image generations that run as a provider job and are polled instead of held open. The image generation docs describe how jobs work and which models support them.
