import { trimCharsEnd } from './primitives/trim-chars.js';

/** Shared guarded-reader contracts and refusal identity; native filesystem effects remain in platform. */
// A distinct refusal class lets tool adapters treat rejected paths/content as actionable input
// problems instead of redacting them as an internal crash.
/** Refusal of a malformed, denied, escaped, or over-limit file operation. */
export class FsFilePathError extends Error {
    readonly code?: 'outside_root' | 'too_large';
    constructor({ message, code }: {
        message: string;
        code?: 'outside_root' | 'too_large';
    }) {
        super(message);
        this.name = "FsFilePathError";
        if (code !== undefined) this.code = code;
    }
}
export interface DenyRules {
    segments: ReadonlySet<string>;
    filenamePatterns: readonly RegExp[];
}
// Default case-insensitive APFS can open LONG S/KELVIN SIGN aliases of denied names that plain
// toLowerCase or non-Unicode /i misses. Windows also ignores trailing dots/spaces and opens
// name::$DATA as name. Compare raw AND folded names: folding may add denials, never remove them,
// and must not change the path actually opened.
function foldFsNameForDenylist(name: string): string {
    const streamAt = name.indexOf(":");
    const withoutStream = streamAt === -1 ? name : name.slice(0, streamAt);
    const withoutTrailing = trimCharsEnd({ text: withoutStream, chars: ". " });
    return withoutTrailing.toLowerCase().toUpperCase().toLowerCase();
}

/** Apply the same filename policy to a host-approved attachment without inventing a filesystem path. */
export function isGuardedFileNameDenied({ fileName, denyRules }: { fileName: string; denyRules: DenyRules }): boolean {
    const folded = foldFsNameForDenylist(fileName);
    return denyRules.filenamePatterns.some(pattern => new RegExp(pattern).test(fileName) || new RegExp(pattern).test(folded));
}

export function isGuardedPathSegmentDenied({ segmentName, denyRules }: { segmentName: string; denyRules: DenyRules }): boolean {
    return denyRules.segments.has(segmentName.toLowerCase()) || denyRules.segments.has(foldFsNameForDenylist(segmentName));
}

export interface GuardedReaderLimits {
    maxFileBytes: number;
    binarySniffBytes: number;
    maxListedFiles: number;
    maxWalkDepth: number;
    maxWalkEntries: number;
}
export interface GuardedFileReader {
    resolve(required: {
        relativePath: string;
    }): string;
    read(required: {
        relativePath: string;
    }): {
        content: string;
        bytes: number;
    };
    readBytes(required: {
        relativePath: string;
        maxBytes: number;
    }): Promise<Uint8Array>;
    list(required: Record<string, never>, optional?: {
        relativePath?: string;
    }): {
        files: string[];
        truncated: boolean;
    };
    isDeniedFileName(required: {
        fileName: string;
    }): boolean;
    isDeniedPathSegment(required: {
        segmentName: string;
    }): boolean;
}
