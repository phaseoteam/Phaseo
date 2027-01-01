---
"@phaseo/web": patch
---

Fix model page metadata for search and ad crawlers. Mediapartners-Google and other Google crawler user agents now receive the model title and correct robots tag in the first HTML; streamed metadata updates the full head (including robots and canonical) for browsers, and the model layout no longer forces noindex before the overview metadata resolves. Model indexability now uses the live availability count so callable models with external override routes stay indexable, and the sitemap lists /chat/speech instead of the /chat/audio redirect.
