---
"@phaseo/web": patch
---

The Image room offers SVG output on GPT Image 2.6 again. When SVG is picked on a model that needs a text model to write it, an "SVG writer model" setting appears, listing the available OpenAI text models with GPT-5 nano as the default, and the room sends it as `svg.model`. The setting stays hidden for other formats and for Nano Banana 3, which writes SVG itself. The room also reads stored image settings that a route keeps as a list, not only as a map.
