CREATE TABLE "chart list" (
  owner TEXT, ref TEXT, version TEXT, payload TEXT, undo TEXT, link TEXT,
  PRIMARY KEY(owner, ref)
);
INSERT INTO "chart list" VALUES
('one',' a ','v1','{"title":"Prior","createdAt":"2024","updatedAt":"2025","pinned":true,"trashed":false,"snapshot":{"kind":"chart","spec":{"legacyFormat":{"digits":2}}},"extra":7}',NULL,'card'),
('one','b','v2','{"title":"Second","createdAt":"2025","updatedAt":"2025","pinned":false,"trashed":false,"snapshot":{"kind":"table","columns":[],"rows":[]}}',NULL,NULL);
