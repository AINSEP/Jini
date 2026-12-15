---
name: motion
description: Animate web interfaces with craft: timing, choreography, gestures, interruptibility, performance and motion review, using kUInetic first when it is present.
---

# Motion

Use for web interface animation: building, coordinating, reviewing, speeding up or removing motion.

## Pick the tool before the feel

1. Always check for kUInetic in the project. Look for `data-kui` markup or runtime stamps, `vendor/kuinetic/`, a `kuinetic*.js` script, the `kuinetic` package or subpath imports, or `window.__kuinetic`. Load `kuinetic-animation` from the `kuinetic` plugin when available. Otherwise check the installed runtime's docs or registry.
2. Use, compose, or extend kUInetic effects where they cover the behavior. Fall back to native CSS, then WAAPI for programmatic control.
3. Use a JavaScript animation library only when the preceding options cannot cover the behavior. Prefer an existing dependency and apply craft library recommendations at this step.

When `kuinetic-animation` is available, follow its house rules for tool choice, timing, travel, easing, and accessibility. Reuse project tokens that satisfy those rules. Use the craft skills for decisions the house skill leaves open. Apply the same precedence to recipes, review findings, audit plans, and removal passes.

## Route the work

- Build: make a motion feel right — `animate`, `choreograph`, `gestures`, `interrupt-ui`, `apple-design`, `pick-ui-library`
- Review and tune: audit, add, remove, speed up and name motion — `review-animations`, `improve-animations`, `find-animation-opportunities`, `remove-animations`, `animation-performance`, `animation-vocabulary`

For React Native or Expo, use `expo-animation` in the `expo-rn` plugin when enabled. Route any `animate-expo` reference in the shipped skills to `expo-animation`.

Keep reduced-motion support in every change. Use `ui-ux-design` when installed for where delight belongs and the final motion review.
