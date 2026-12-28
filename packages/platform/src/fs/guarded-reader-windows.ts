/**
 * Windows filesystem adapter for the guarded reader's descriptor reads.
 *
 * Windows Node has no `O_NOFOLLOW` or `O_NONBLOCK`, so the native filesystem cannot satisfy
 * `descriptorRead`. This adapter provides the no-follow guarantee by identity instead: the final
 * component must not be a link (junctions report as links), and the opened descriptor must be the
 * same file that was checked. A swap between the two steps changes the identity and is refused.
 * Like `O_NOFOLLOW`, this does not protect against ancestor-directory replacement.
 *
 * POSIX permission bits are not meaningful on Windows, so `descriptorRead.exactMode` is not supported.
 */
import nodeFs from "node:fs";
import type { GuardedReaderFilesystem } from "./guarded-reader.js";

// Private capability markers. They are stripped before the native open and never reach the system.
const NO_FOLLOW = 0x4000_0000;
const NON_BLOCKING = 0x2000_0000;

/** Pass as `filesystem` to `createGuardedFileReader` on a Windows host. */
export function createWindowsGuardedReaderFilesystem(
    _required: Record<string, never>,
    { filesystem = nodeFs }: { filesystem?: GuardedReaderFilesystem } = {},
): GuardedReaderFilesystem {
    return {
        ...filesystem,
        constants: { ...nodeFs.constants, ...filesystem.constants, O_NOFOLLOW: NO_FOLLOW, O_NONBLOCK: NON_BLOCKING },
        openSync: ((path: nodeFs.PathLike, flags: number) => {
            if (typeof flags !== "number" || !(flags & NO_FOLLOW)) return filesystem.openSync(path, flags);
            return openSameFile(path, flags & ~(NO_FOLLOW | NON_BLOCKING), filesystem);
        }) as typeof nodeFs.openSync,
    };
}

function openSameFile(path: nodeFs.PathLike, flags: number, filesystem: GuardedReaderFilesystem): number {
    if (!filesystem.fstatSync) throw new TypeError("the Windows guarded reader adapter requires fstatSync");
    // NTFS file ids exceed Number precision, so identities are compared as bigint.
    const checked = filesystem.lstatSync(path, { bigint: true });
    if (checked.isSymbolicLink()) throw new Error("refusing to open a link");
    const fd = filesystem.openSync(path, flags);
    try {
        const opened = filesystem.fstatSync(fd, { bigint: true });
        // A volume without file ids reports zero, which cannot prove identity.
        if (checked.ino === 0n || opened.ino !== checked.ino || opened.dev !== checked.dev) {
            throw new Error("the file changed while it was being opened");
        }
        return fd;
    } catch (error) {
        filesystem.closeSync(fd);
        throw error;
    }
}
