/** Historical v1 fixture builder, kept out of the published writer surface. */
import { randomBytes, scrypt } from "node:crypto";
import { FixedRootKeyKeyring } from "../../keyring.env.js";
import { AesGcmSecretSealer } from "../../secret-sealer.aesgcm.js";
import type { SealedSecret } from "@jini-ai/core/contracts/vault";

const FORMAT = "jini-passphrase-envelope";
const HKDF_SALT = "jini-passphrase-envelope-v1";
const SCRYPT_MAX_MEMORY = 128 * 1024 * 1024;

interface ScryptHeader {
  name: "scrypt";
  salt: string;
  N: number;
  r: number;
  p: number;
}

interface Envelope {
  header: { format: typeof FORMAT; version: 1; kdf: ScryptHeader };
  sealed: SealedSecret;
}

/** Optional randomness port for reproducible wire fixtures; production uses Node's CSPRNG. */
export interface PassphraseEnvelopeOptions {
  randomBytesFn?: (input: { byteLength: number }) => Uint8Array;
}

/** Build authenticated v1 test data, including documents the live reader must reject. */
export async function createPassphraseFixture(
  { payload, passphrase }: { payload: string; passphrase: string },
  options: PassphraseEnvelopeOptions = {},
): Promise<string> {
  const randomBytesFn = options.randomBytesFn ?? (({ byteLength }) => randomBytes(byteLength));
  const salt = Buffer.from(randomBytesFn({ byteLength: 16 }));
  const header: Envelope["header"] = {
    format: FORMAT, version: 1,
    kdf: { name: "scrypt", salt: salt.toString("hex"), N: 32768, r: 8, p: 1 },
  };
  const keyring = await deriveKeyring({ passphrase, kdf: header.kdf });
  const sealer = new AesGcmSecretSealer({ keyring }, { randomBytesFn });
  const sealed = await sealer.seal({
    plaintext: payload, key: await keyring.activeKey({}), aad: JSON.stringify(header),
  });
  return JSON.stringify({ header, sealed });
}

/** scrypt supplies only a temporary root; the existing keyring owns HKDF domain separation. */
async function deriveKeyring({ passphrase, kdf }: { passphrase: string; kdf: ScryptHeader }): Promise<FixedRootKeyKeyring> {
  const root = await new Promise<Buffer>((resolve, reject) => {
    scrypt(passphrase, Buffer.from(kdf.salt, "hex"), 32,
      { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: SCRYPT_MAX_MEMORY },
      (error, key) => error ? reject(error) : resolve(key));
  });
  try {
    return new FixedRootKeyKeyring({ hex: root.toString("hex"), hkdfSalt: HKDF_SALT });
  } finally {
    // The keyring copies the derived bytes; do not retain the temporary scrypt buffer as well.
    root.fill(0);
  }
}
