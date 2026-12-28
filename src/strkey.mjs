// Minimal Stellar StrKey validation for account ids (G...), stdlib only.
// Layout: 1 version byte (6 << 3 = 48 for ed25519 public key) + 32 raw bytes
// + 2-byte CRC16-XModem checksum (little-endian), base32-encoded (RFC 4648,
// no padding) -> 56 characters. This catches typos before we ever ask Horizon.

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ACCOUNT_VERSION_BYTE = 48; // 6 << 3

function crc16Xmodem(buffer) {
  let crc = 0x0000;
  for (const byte of buffer) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function base32Decode(text) {
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of text) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 0x1f];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 0x1f];
  return out;
}

/** True iff `text` is a checksum-valid Stellar account id (G...). */
export function isValidAccountId(text) {
  if (typeof text !== 'string' || !/^G[A-Z2-7]{55}$/.test(text)) return false;
  const decoded = base32Decode(text);
  if (!decoded || decoded.length !== 35) return false;
  if (decoded[0] !== ACCOUNT_VERSION_BYTE) return false;
  const payload = decoded.subarray(0, 33);
  const checksum = decoded.readUInt16LE(33);
  return crc16Xmodem(payload) === checksum;
}

/**
 * Encode 32 raw bytes as an account id. Used to build deterministic,
 * checksum-valid fixture/example addresses in tests — these are public ids
 * only, no secret key is involved or known.
 */
export function encodeAccountId(rawBytes) {
  if (!Buffer.isBuffer(rawBytes) || rawBytes.length !== 32) {
    throw new Error('encodeAccountId expects a 32-byte Buffer');
  }
  const payload = Buffer.concat([Buffer.from([ACCOUNT_VERSION_BYTE]), rawBytes]);
  const checksum = Buffer.alloc(2);
  checksum.writeUInt16LE(crc16Xmodem(payload), 0);
  return base32Encode(Buffer.concat([payload, checksum]));
}
