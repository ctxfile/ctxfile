import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

// Encryption for the phone channel. The pairing key arrives by QR code, so both sides already
// share a secret. Each connection derives its own keys from it, one per direction.

export interface Greeting {
  /** The pairing key. */
  key: string;
  /** Random values picked by each side for this connection. */
  stationNonce: string;
  screenNonce: string;
}

const encode = (text: string) => new TextEncoder().encode(text);
const TEXT = 0;
const AUDIO = 1;

/** Shows that a phone holds the pairing key, bound to this connection and to the name it gave. */
export function screenProof({ key, stationNonce, screenNonce }: Greeting, name: string): string {
  const message = JSON.stringify(["ctxfile-voice/screen", stationNonce, screenNonce, name]);
  return bytesToHex(hmac(sha256, encode(key), encode(message)));
}

/**
 * Seals every message after the greeting. The counter is implicit, so a message that is
 * changed, replayed, dropped or reordered on the way fails to open.
 */
export class SecureLink {
  private readonly keys: { send: Uint8Array; receive: Uint8Array };
  private sent = 0;
  private received = 0;

  constructor({ key, stationNonce, screenNonce }: Greeting, side: "station" | "screen") {
    const salt = encode(JSON.stringify([stationNonce, screenNonce]));
    const material = hkdf(sha256, encode(key), salt, encode("ctxfile-voice/1"), 64);
    const [station, screen] = [material.slice(0, 32), material.slice(32)];
    this.keys = side === "station" ? { send: station, receive: screen } : { send: screen, receive: station };
  }

  seal(data: string | Uint8Array): Uint8Array<ArrayBuffer> {
    const body = typeof data === "string" ? encode(data) : data;
    const plain = new Uint8Array(body.length + 1);
    plain[0] = typeof data === "string" ? TEXT : AUDIO;
    plain.set(body, 1);
    return new Uint8Array(chacha20poly1305(this.keys.send, nonce(this.sent++)).encrypt(plain));
  }

  /** Returns text or audio. Throws if the message was not sealed by the other side, in this order. */
  open(data: Uint8Array): string | Uint8Array {
    const plain = chacha20poly1305(this.keys.receive, nonce(this.received++)).decrypt(data);
    const body = plain.subarray(1);
    if (plain[0] === AUDIO) return body;
    if (plain[0] === TEXT) return new TextDecoder().decode(body);
    throw new Error("Unknown message");
  }
}

function nonce(count: number): Uint8Array {
  const bytes = new Uint8Array(12);
  new DataView(bytes.buffer).setUint32(4, Math.floor(count / 2 ** 32));
  new DataView(bytes.buffer).setUint32(8, count >>> 0);
  return bytes;
}
