---
"@phaseo/web": patch
"@phaseo/gateway-api": patch
---

The Image room now reads each model's image options from the catalogue (sizes, image sizes, styles, backgrounds, output formats, their defaults and the image count limit), so a value added to a model's stored parameters appears in the room without a code change. It adds Background and Output format settings when a model lists them, shows JPEG and SVG results correctly, and gives Gemini and Nano Banana models aspect ratios and image sizes instead of generic pixel sizes.

Any other setting a model's route stores now appears in the Image room too, with a control that fits it: a list of values is a dropdown, a number a number field, an on/off setting a switch and free text a text field. This brings seed (with a random-seed button), negative prompt, steps, guidance, compression, complexity, moderation, watermark, prompt enhancement and resolution to the models that list them. The catalogue's rules apply in the room, so compression appears only for JPEG and a transparent background is not offered with JPEG on Nano Banana 3. Routes that store `aspect_ratio` (Grok Imagine) now get that field instead of `size`, which xAI reads as its 1k/2k resolution.

For Nano Banana 3 the image API now accepts `quality: "8K"`, `background` (`transparent`, `opaque` or `auto`) and `output_format` (`png`, `jpeg`, or `svg` for layered SVG made by the model itself, with no `svg.model` needed). Reasoning effort maps to its minimal, medium and high thinking levels, and interim images from thinking are no longer returned as results.
