---
"@phaseo/web": patch
---

Every benchmark publisher now has its own page at /benchmarks/publishers/{publisher}, with the leading models on its indexes, a ranked chart of the top 15 with their confidence intervals, and every board it publishes, plus a list of all publishers at /benchmarks/publishers. Publisher names on model pages, benchmark pages and the benchmarks index link there (Artificial Analysis links to its existing page). Publisher logos no longer sit on a white tile: dark marks invert or use a dark version in dark mode, and the Arena, Julius AI, Goodhart Labs and BoardBench logos lose their baked-in backgrounds. The score chart on benchmark pages greys out all but the top 10, draws the best score so far as a line, and shows the top 10's confidence intervals.
