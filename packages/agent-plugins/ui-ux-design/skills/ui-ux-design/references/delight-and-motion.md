# Delight and Motion

Use this reference when the product should feel lively, memorable, or distinctive without sacrificing usability.

This file selects where delight and personality belong. `ui-loop.md` owns the final
motion/restraint review and accessibility baseline.
For web animation timing, easing, and micro-interaction recipes, use the
`kuinetic-animation` skill in the `kuinetic` plugin when enabled. If kUInetic is
present, also read the skill's `references/catalog.md`. Use the `motion` plugin
when enabled for choreography, gestures, and motion review.

## Default Rule

Delight is optional. Clarity, speed, and accessibility are not.

## Appropriate Uses

- celebratory success states
- onboarding encouragement
- empty states that benefit from warmth
- lightweight hover/focus feedback
- brand personality in low-risk surfaces

## Microcopy Rules

Use personality carefully in:

- loading text
- empty states
- success confirmations
- low-severity errors

Keep copy:

- short
- helpful
- brand-consistent
- non-patronizing

Avoid jokey or cute copy in high-stress flows such as payments, security, legal consent, or destructive actions.

## Delight Spectrum

- subtle: hover, focus, small success feedback
- moderate: celebratory completion feedback, richer empty states, guided encouragement
- strong: campaign-specific personality, easter eggs, playful brand moments

Default to subtle unless the product context supports more.

## Anti-Patterns

- confetti for routine actions
- whimsical error text during serious failure states
- animations that slow repeated workflows
- easter eggs on business-critical surfaces
- personality that breaks brand trust
