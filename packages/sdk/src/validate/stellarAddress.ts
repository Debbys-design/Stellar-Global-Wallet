/**
 * Ported verbatim from `backend/src/utils/stellarAddress.ts` (issue #103) so
 * the backend and any SDK consumer (web, mobile) validate addresses with
 * exactly the same rule instead of two copies drifting apart. The backend
 * now re-exports from here — see that file's comment.
 */
export function isGAddress(value: string): boolean {
  if (typeof value !== "string") {
    return false;
  }
  return value.startsWith("G") && value.length === 56;
}

/**
 * Muxed (M...) address parsing shared with `backend/src/utils/muxed.ts`.
 *
 * An M-address is a 56-character StrKey: version byte `0x60` (M), a 32-byte
 * ed25519 public key, an 8-byte big-endian sub-account id, and a 2-byte
 * CRC16-XModem checksum. Parsing must be identical in the backend and SDK so
 * a divergent implementation can never credit the wrong sub-account.
 */
export interface ParsedMuxedAddress {
  /** Underlying G... address (56 chars). */
  accountId: string;
  /** Sub-account id encoded in the M-address. */
  subAccountId: bigint;
}

const MUXED_VERSION_BYTE = 0x60;
const MUXED_LENGTH = 56;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

function base32Decode(value: string): Uint8Array | null {
  let bits = 0;
  let buffer = 0;
  const out: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(value[i]);
    if (idx === -1) {
      return null;
    }
    buffer = (buffer << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let buffer = 0;
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    buffer = (buffer << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(buffer >> bits) & 0x1f];
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(buffer << (5 - bits)) & 0x1f];
  }
  return out;
}

/**
 * Parse an M... muxed address into its underlying G... account and sub-account
 * id. Returns `null` for anything that is not a checksum-valid M-address.
 */
export function parseMuxedAddress(value: string): ParsedMuxedAddress | null {
  if (typeof value !== "string" || value.length !== MUXED_LENGTH) {
    return null;
  }
  if (!value.startsWith("M")) {
    return null;
  }
  const decoded = base32Decode(value);
  if (!decoded || decoded.length !== 43) {
    return null;
  }
  const payload = decoded.subarray(0, 41);
  const checksum = (decoded[41] << 8) | decoded[42];
  if (crc16Xmodem(payload) !== checksum) {
    return null;
  }
  if (payload[0] !== MUXED_VERSION_BYTE) {
    return null;
  }
  const accountBytes = payload.subarray(1, 33);
  const subAccountBytes = payload.subarray(33, 41);
  let subAccountId = 0n;
  for (let i = 0; i < subAccountBytes.length; i++) {
    subAccountId = (subAccountId << 8n) | BigInt(subAccountBytes[i]);
  }
  const gPayload = new Uint8Array(33);
  gPayload[0] = 0x30; // G version byte
  gPayload.set(accountBytes, 1);
  const gChecksum = crc16Xmodem(gPayload);
  const gBytes = new Uint8Array(35);
  gBytes.set(gPayload, 0);
  gBytes[33] = (gChecksum >> 8) & 0xff;
  gBytes[34] = gChecksum & 0xff;
  return { accountId: base32Encode(gBytes), subAccountId };
}

export function isMAddress(value: string): boolean {
  return parseMuxedAddress(value) !== null;
}

export const publicKeyMessage =
  "Invalid public key: only G... addresses are supported. Muxed (M...) addresses are not accepted; use the underlying G... address instead.";

export const destinationMessage =
  "Invalid destination: only G... addresses are supported. Muxed (M...) addresses are not accepted; use the underlying G... address instead.";
