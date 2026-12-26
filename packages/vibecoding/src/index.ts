/**
 * @module @jini-ai/vibecoding
 *
 * Conversational artifact authoring, target-agnostic.
 *
 * The root entry re-exports `./core` for convenience. Importing `@jini-ai/vibecoding/core`
 * directly is equivalent and states the universal-runtime intent more plainly.
 */
export * from "./core/index.js";
export { createReactStarterChecks } from "./react-starter.js";
