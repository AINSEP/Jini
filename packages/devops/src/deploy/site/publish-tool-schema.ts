/** `deployment_preview_static_publish`'s input — the same target-discriminated shape
 *  `publish-site.ts`'s trigger route body uses, with optional `projectName` for authenticated provider inspection. A preview never runs a real
 *  publish. Reused (spread) by
 *  {@link EXECUTE_STATIC_PUBLISH_SCHEMA} below, which adds the one field a real publish needs. */
const PREVIEW_STATIC_PUBLISH_SCHEMA = {
  type: "object",
  // Each host's own config fields (its `configFields` in deployment_get_static_publish_capabilities),
  // as top-level strings. The handler refuses any key the chosen host does not declare.
  additionalProperties: { type: "string" },
  required: ["target"],
  properties: {
    projectName: { type: "string", title: "Project name", description: "Use the same project label at preview and execute. Required for authenticated provider resource/domain inspection." },
    credentialId: { type: "string", title: "Saved connection", description: "Optional ID of the saved connection the user chose for this host. Use the same ID for preview and publish. Never pass a token or secret here." },
    target: {
      type: "string",
      title: "Hosting provider",
      description:
        "Use a providerId from deployment_get_static_publish_capabilities. Pass the provider's required configFields as top-level strings alongside target. Undeclared fields are refused. The provider computes the base path from its configuration.",
    },
  },
} as const;

/** `deployment_execute_static_publish`'s input — {@link PREVIEW_STATIC_PUBLISH_SCHEMA}'s fields plus
 *  `projectName`, the one field a real publish needs that a preview does not. Carries only an optional saved connection ID, never a
 *  token or usable credential — see this file's header for why that is structural, not just
 *  undocumented. */
export const EXECUTE_STATIC_PUBLISH_SCHEMA = {
  type: "object",
  additionalProperties: PREVIEW_STATIC_PUBLISH_SCHEMA.additionalProperties,
  required: ["target", "projectName"],
  properties: {
    ...PREVIEW_STATIC_PUBLISH_SCHEMA.properties,
    projectName: {
      type: "string",
      title: "Project name",
      description: "Required label for this publish, 1 to 200 characters. The host uses it as a commit message or to choose a project name. Use the same label you passed to deployment_preview_static_publish.",
    },
  },
} as const;

