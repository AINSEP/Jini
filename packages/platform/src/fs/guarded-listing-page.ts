import { FsFilePathError } from '@jini-ai/core/filesystem';
import type { GuardedListingOptions, GuardedListingResult } from './guarded-reader.js';

/** Validate page controls even for raw callers bypassing a tool schema; no filesystem effects. */
export function listingPageOptions(input: GuardedListingOptions, { maxDepth, maxFiles }: { maxDepth: number; maxFiles: number }): {
    depth: number; limit: number; maxOutputBytes: number; offset: number;
} {
    const depth = input.depth ?? 1, limit = input.limit ?? Math.min(100, maxFiles), maxOutputBytes = input.maxOutputBytes ?? 8000;
    for (const [name, value, max] of [["depth", depth, maxDepth], ["limit", limit, maxFiles], ["maxOutputBytes", maxOutputBytes, Number.MAX_SAFE_INTEGER]] as const) {
        if (!Number.isSafeInteger(value) || value < 1 || value > max)
            throw new FsFilePathError({ message: `${name} must be an integer between 1 and ${max}` });
    }
    if (maxOutputBytes < 512)
        throw new FsFilePathError({ message: "maxOutputBytes must be at least 512 to fit listing metadata" });
    return { depth, limit, maxOutputBytes, offset: listingOffset(input) };
}

/** Parse only cursors the pager can issue; refuse unsafe numeric offsets before traversal. */
function listingOffset({ cursor = "0" }: Pick<GuardedListingOptions, "cursor">, _options = {}): number {
    if (typeof cursor !== "string" || !/^(0|[1-9]\d*)$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))
        throw new FsFilePathError({ message: "cursor must be a non-negative integer string returned as nextCursor; keep path/depth fixed" });
    return Number(cursor);
}

/** Bound JSON bytes as well as entry count: long or escaped filenames must not flood model input.
 * Rescanning keeps cursors stateless; the existing traversal budget bounds work on every page.
 * @throws FsFilePathError if one path cannot fit; narrowing path shortens relative entries.
 */
export function paginateListing(listing: GuardedListingResult, { limit, maxOutputBytes, offset }: { limit: number; maxOutputBytes: number; offset: number }): GuardedListingResult {
    const files: string[] = [];
    // Reserve space for truncation guidance, cursor and the tool's root/path envelope.
    let bytes = 512;
    for (const file of listing.files.slice(offset, offset + limit)) {
        const size = Buffer.byteLength(JSON.stringify(file)) + 1;
        if (bytes + size > maxOutputBytes) break;
        files.push(file);
        bytes += size;
    }
    const end = offset + files.length, remaining = Math.max(0, listing.files.length - end);
    if (remaining > 0 && files.length === 0)
        throw new FsFilePathError({ message: "A listing entry exceeds the output budget; pass a narrower path to shorten the relative filename" });
    return listingPageResult({ files, end, remaining, walkTruncated: listing.truncated });
}

/** Never claim an exact count when the traversal budget left directories unscanned. */
function listingPageResult({ files, end, remaining, walkTruncated }: { files: string[]; end: number; remaining: number; walkTruncated: boolean }, _options = {}): GuardedListingResult {
    if (remaining === 0 && !walkTruncated) return { files, truncated: false };
    const count = walkTruncated ? "unknown" : String(remaining);
    return { files, truncated: true,
        ...(!walkTruncated ? { remaining } : {}),
        ...(remaining > 0 ? { nextCursor: String(end) } : {}),
        message: `truncated: ${count} more entries; pass path/depth/cursor to see more. Keep path/depth fixed when paging; restart if files change.${walkTruncated ? " Traversal limit reached; narrow path to inspect unscanned directories." : ""}` };
}
