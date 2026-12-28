import { useState } from "react";
import { createConsoleLogger, type JsonObject } from "@jini-ai/core/primitives";
import type { Translate } from "@jini-ai/core/text";
import { isPlausibleMediaRefId } from "../../../../widgets/markers/media-reference.js";

const logger = createConsoleLogger({ prefix: "[post-block-picker]" });

export interface PostBlockPickerProps {
  patterns?: readonly { id: string; label: string; blocks: readonly JsonObject[] }[];
  pickMedia: () => Promise<{ id: string; alt?: string } | null>;
  /** Supply the mounted editor's ProseMirror schema. */
  schema: { nodeFromJSON(json: JsonObject): { check(): void } };
  /** Insert all blocks as a single edit. */
  insertBlocks: (blocks: JsonObject[]) => boolean;
  t: Translate;
}

const DEFAULT_PATTERNS: NonNullable<PostBlockPickerProps["patterns"]> = [
  { id: "section", label: "Heading and paragraph", blocks: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Section heading" }] },
    { type: "paragraph" },
  ] },
  { id: "quote", label: "Quote", blocks: [
    { type: "blockquote", content: [{ type: "paragraph" }] },
  ] },
];

/** Uses the same document nodes as the site renderer and existing media reference resolver. */
export function PostBlockPicker({ patterns = DEFAULT_PATTERNS, pickMedia, schema, insertBlocks, t }: PostBlockPickerProps) {
  const [picking, setPicking] = useState(false);
  const [failed, setFailed] = useState(false);

  function insert(blocks: readonly JsonObject[]) {
    setFailed(false);
    try {
      // A saved pattern is a template: later editor changes must not mutate its source.
      const copy = structuredClone([...blocks]);
      // Check the complete fragment against the live schema before dispatching an edit.
      schema.nodeFromJSON({ type: "doc", content: copy }).check();
      setFailed(!insertBlocks(copy));
    } catch (error) {
      logger.warn({ message: "Could not insert the selected block." }, { error });
      setFailed(true);
    }
  }

  async function insertMedia() {
    setPicking(true);
    setFailed(false);
    try {
      const media = await pickMedia();
      // A cancelled picker leaves the working document alone.
      if (!media) return;
      // The public renderer uses the asset ID as a path segment.
      if (!isPlausibleMediaRefId({ value: media.id })) {
        setFailed(true);
        return;
      }
      insert([{ type: "media", attrs: { assetId: media.id, transformName: "public", alt: media.alt ?? "" } }]);
    } catch (error) {
      logger.warn({ message: "Could not select a library item." }, { error });
      setFailed(true);
    } finally {
      setPicking(false);
    }
  }

  return (
    <details>
      <summary>{t("Insert block")}</summary>
      {patterns.map(({ id, label, blocks }) => (
        <button key={id} type="button" disabled={picking} onClick={() => insert(blocks)}>{t(label)}</button>
      ))}
      <button type="button" disabled={picking} onClick={() => void insertMedia()}>{t("Media from library")}</button>
      {failed && <p role="alert">{t("Could not insert this block.")}</p>}
    </details>
  );
}
