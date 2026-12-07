---
name: "web-performance"
description: "Diagnose and verify browser performance using Core Web Vitals, asset budgets, caching, route splitting and React rendering guidance."
---

# Web performance

Start with the symptom and the affected route. Use field data if available,
then reproduce with a representative device, network, and production build.
Distinguish loading, interaction latency, layout shifts, and backend delays.
Do not optimize rendering before demonstrating that rendering is the bottleneck.

Use the [web performance reference](references/web-performance-targets.md)
for budgets, image delivery, React rendering and route-level splitting.
Measure before and after under equivalent conditions. Keep a concrete budget
or regression check for the metric the change was meant to improve.
