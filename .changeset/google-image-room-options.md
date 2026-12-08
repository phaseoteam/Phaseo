---
"@phaseo/web": patch
"@phaseo/gateway-api": patch
---

The Image room now offers Gemini and Nano Banana models their own settings: an aspect ratio list and an image size list (1K, 2K and 4K, plus 512 on Gemini 3.1 Flash Image and 8K on Nano Banana 3), where before it showed the generic pixel sizes and a "standard" quality that Google ignores. For Nano Banana 3 the image API now accepts `quality: "8K"` and `background` (`transparent`, `opaque` or `auto`), reasoning effort maps to its minimal, medium and high thinking levels, and interim images from thinking are no longer returned as results.
