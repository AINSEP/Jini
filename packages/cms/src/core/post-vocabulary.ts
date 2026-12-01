/**
 * @file The post vocabulary every CMS capability shares: the publication states a post can hold and
 * the kinds a public reader (theme, SEO, widgets) may be handed. A leaf module with no runtime imports, on
 * purpose, so any domain entry can name these unions without reaching another domain.
 *
 * A host whose storage holds more kinds than the public ones (for example a kind that is stored
 * beside posts but only ever read by its own authoring surface) extends {@link PublicPostKind} in
 * its own code instead of widening the public union here.
 */

/** Publication state of a stored post or page. */
export type PostStatus = "draft" | "published";

export type PublicPostKind = import("@jini-ai/core/contracts/site/cms-core").PublicPostKind;
