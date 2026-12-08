---
"@phaseo/web": patch
"@phaseo/gateway-api": patch
---

The Image room now reads each model's image options from the catalogue (sizes, image sizes, styles, backgrounds, output formats, their defaults and the image count limit), so a value added to a model's stored parameters appears in the room without a code change. It adds Background and Output format settings when a model lists them, shows JPEG and SVG results correctly, and gives Gemini and Nano Banana models aspect ratios and image sizes instead of generic pixel sizes.

For Nano Banana 3 the image API now accepts `quality: "8K"`, `background` (`transparent`, `opaque` or `auto`) and `output_format` (`png`, `jpeg`, or `svg` for layered SVG made by the model itself, with no `svg.model` needed). Reasoning effort maps to its minimal, medium and high thinking levels, and interim images from thinking are no longer returned as results.
