---
"@jini-ai/agent-plugins": minor
"@jini-ai/ui": minor
---

Add a precedence contract for plugin UI CSS. `@jini-ai/ui` exports the canonical layer order
(`PLUGIN_UI_LAYERS`, `PLUGIN_UI_LAYER_ORDER`, `@jini-ai/ui/styles/plugin-layers.css`).
`@jini-ai/agent-plugins/plugin-ui` layers and scopes plugin stylesheets (`scopePluginCss`,
`scopePluginLookCss`, `scopePluginVendorCss`) and switches per-plugin looks at run time (`createPluginUiLookController`);
`readAgentPluginHtmlFragment` now wraps fragments in a `data-jini-plugin` root and
`readAgentPluginAsset` serves CSS already scoped. `lifecycle/host-tools` adds the
`plugin_ui_set_look` tool.
