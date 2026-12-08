---
"@phaseo/web": patch
---

The models page loads faster. Its HTML now carries only the first 48 models of the default view instead of the whole catalogue, so it is about a quarter of the size, and the browser fetches the full list once the page is showing. Signed-out visitors get the page from a short-lived edge copy: a minute fresh, then served while a new copy is rendered for up to ten minutes. Filtered links and signed-in visitors are always rendered for them.
