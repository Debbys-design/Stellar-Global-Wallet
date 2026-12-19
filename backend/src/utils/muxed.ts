/** Largest muxed account ID: muxed IDs are uint64 (SEP-0023). */
export const MAX_MUXED_ID = 18446744073709551615n;

/**
 * Whether `value` is a valid muxed sub-account ID: a non-negative integer
 * within uint64, given as a JSON number (safe integers only) or a decimal
 * string (needed above 2^53, which JSON numbers can't carry exactly).
 */
export function isValidMuxedId(value: unknown): boolean {
  let id: bigint;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) return false;
    id = BigInt(value);
  } else if (typeof value === "string" && /^\d{1,20}$/.test(value)) {
    id = BigInt(value);
  } else {
    return false;
  }
  return id >= 0n && id <= MAX_MUXED_ID;
}

/**
 * Parse a muxed sub-account ID from a JSON number or decimal string.
 * Returns `null` for anything that is not a valid uint64 muxed ID.
 *
 * Shared parsing semantics with the SDK validator: leading zeros are
 * accepted for decimal strings, but the numeric value must fit in uint64.
 */
export function parseMuxedId(value: unknown): bigint | null {
  if (!isValidMuxedId(value)) return null;
  return typeof value === "number" ? BigInt(value) : BigInt(value as string);
}

/**
 * Extract the muxed sub-account ID from a SEP-0023 M-address.
 *
 * M-addresses are StrKey-encoded with version byte 12 (MUXED_ACCOUNT),
 * followed by a 32-byte ed25519 public key and an 8-byte big-endian uint64
 * sub-account ID. Returns `null` for malformed or non-M addresses.
 */
export function parseMuxedAddress(address: unknown): bigint | null {
  if (typeof address !== "string" || !address.startsWith("M")) return null;
  // Base32 alphabet used by StrKey (RFC 4648, no padding).
  if (!/^[A-Z2-7]+$/.test(address)) return null;
  // M-addresses are 69 characters: 1 version byte + 32 key + 8 id = 41 bytes,
  // base32-encoded without padding (ceil(41 * 8 / 5) = 66 chars) plus CRC16.
  if (address.length !== 69) return null;

  const decoded = decodeBase32(address);
  if (!decoded || decoded.length !== 43) return null;

  const version = decoded[0];
  if (version !== 12) return null;

  const payload = decoded.subarray(0, 41);
  const checksum = decoded.subarray(41, 43);
  if (!verifyCrc16(payload, checksum)) return null;

  let id = 0n;
  for (let i = 33; i < 41; i++) {
    id = (id << 8n) | BigInt(payload[i]);
  }
  return id;
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function decodeBase32(input: string): Uint8Array | null {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of input) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
}

function verifyCrc16(payload: Uint8Array, checksum: Uint8Array): boolean {
  let crc = 0x0000;
  for (const byte of payload) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  const expected = (checksum[0] << 8) | checksum[1];
  return crc === expected;
}
