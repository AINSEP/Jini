---
"@jini-ai/cms": minor
---

The widget region tools (`widgets_get_region`, `widgets_bind_region`, `widgets_set_region_placements`) accept a widget area's id as well as its region key. Binding with an existing area's id returns that area instead of creating a second one.

Publishing a form now passes the version it compared to the form write service, so an edit made while the publish runs is reported as a conflict and kept. `contributeFormPublish` calls the host's `updateFormDefinition` and `setFormDefinitionStatus` with a second argument, `{ expectedVersion }`. Hosts must pass it on to the write service's options to get the check. `setFormDefinitionStatus` accepts `expectedVersion`.
