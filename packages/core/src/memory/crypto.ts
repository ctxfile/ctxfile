import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export interface EncryptedBlob {
  iv: string; // base64
  tag: string; // base64
  ciphertext: string; // base64
}

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;

/** Tells one key from another without giving anything of it away. */
export function keyName(key: Buffer): string {
  return createHash("sha256").update("ctxfile memory key\n").update(key).digest("hex").slice(0, 32);
}

/** `aad` binds the ciphertext to its row's stable metadata (id, agent,
    provenance). Passing it makes moving a ciphertext to a different row, or
    tampering with that row's associated metadata, fail authentication. The
    same `aad` must be supplied to decrypt. */
export function encrypt(plaintext: string, key: Buffer, aad?: string): EncryptedBlob {
  if (key.length !== 32) throw new Error("encryption key must be 32 bytes");
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  if (aad !== undefined) cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export function decrypt(blob: EncryptedBlob, key: Buffer, aad?: string): string {
  if (key.length !== 32) throw new Error("encryption key must be 32 bytes");
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(blob.iv, "base64"));
  if (aad !== undefined) decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(blob.ciphertext, "base64")), decipher.final()]).toString("utf8");
}
