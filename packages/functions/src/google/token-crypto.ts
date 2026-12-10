import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";
const IV_BYTES = 12;
const KEY_BYTES = 32;

function keyFrom(base64Key: string): Buffer {
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== KEY_BYTES) {
    throw new Error(`ROOMS_TOKEN_KEY must be ${KEY_BYTES} bytes, base64-encoded.`);
  }
  return key;
}

/**
 * Encrypts a Google refresh token for storage with AES-256-GCM.
 *
 * `context` is bound in as additional data, so a token can only be decrypted
 * for the record it was written to: one copied into another office's
 * connection fails to decrypt rather than letting that office use it.
 */
export function encryptToken(plaintext: string, base64Key: string, context: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(base64Key), iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), encrypted]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

/** Reverses {@link encryptToken}. Throws if the key, context or data don't match. */
export function decryptToken(sealed: string, base64Key: string, context: string): string {
  const [version, iv, tag, encrypted] = sealed.split(".");
  if (version !== VERSION || !iv || !tag || encrypted === undefined) {
    throw new Error("Not an encrypted token.");
  }
  const decipher = createDecipheriv("aes-256-gcm", keyFrom(base64Key), Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}
