# Search Visibility

Install the plugin through the agent-plugin lifecycle. It contributes four read-only tools and uses no credentials or network capabilities.

- `validate_entity_graph` checks a version 1 graph of brands, products, documentation, and features. Use stable entity IDs in directed relationships and absolute HTTP(S) canonical URLs.
- `validate_knowledge_sitemap` checks a version 1 document containing the graph, answers with section deep links, authority claims with source links, and optional crawler variants. The payload schemas are shipped as JSON.
- `compare_sitemap_topology` compares URL lists extracted from two sitemap snapshots. Pass full URLs from one hostname per snapshot. A review signal requires at least 10 shared paths and 80 percent coverage of the reference by default. You can override either threshold. Treat overlap as a reason to review the evidence.
- `report_ai_citations` groups observed citation links by page and answer engine. Supply a timestamped snapshot containing the engine, query, and source URLs, and optionally an earlier snapshot. Use an empty sources list for a completed observation with no citations. Gains and losses are reported only for matching engine and query pairs.

The plugin declares a citation dashboard fragment. After mounting it, import `mountCitationDashboard` from `ui/citations.mjs` and pass the fragment element and the result of `report_ai_citations`. It shows cited pages and changes for the supplied snapshot. Hosts can collect snapshots periodically and route review signals or citation changes to their alert channel.
