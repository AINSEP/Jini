import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";

/** Production attribution is read-only and comes only from structured origin metadata. It never
 * becomes creator identity, editable credit or a description of what the image shows. */
export function MediaGenerationFacts({ item, t }: {
  item: Pick<AdminMedia, "provenance">;
  t: (key: string) => string;
}, _optional = {}) {
  const origin = item.provenance;
  if (origin?.kind !== "generated") return null;
  return (
    <>
      <p className="jini-hint"><span>{t("Provider")}</span>: <span>{origin.provider ?? t("Unknown")}</span></p>
      <p className="jini-hint"><span>{t("Model")}</span>: <span>{origin.model ?? t("Unknown")}</span></p>
    </>
  );
}
