---
"@phaseo/web-api": patch
---

Provider catalogue polls no longer re-apply a feed whose document is identical to the last applied one when no review or edit is pending, the same as an HTTP 304 for feeds that send no ETag. This stops unchanged EmpirioLabs syncs from rewriting live routing rows every six hours.
