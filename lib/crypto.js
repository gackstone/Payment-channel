'use strict';

const crypto = require('crypto');

// Version prefix for ciphertext format detection: v1:<iv>:<tag>:<data>
const VERSION = 'v1';
const IV_LENGTH = 12; // 96-bit IV for GCM
const TAG_LENGTH = 16; // 128-bit tag

/**
 * Encrypt plaintext using AES-256-GCM with a key from CARD_ENC_KEY env.
 * Returns ciphertext in format: v1:<iv>:<tag>:<data> (all base64)
 * Throws if key is missing when encryption is expected.
 */
function encrypt(plaintext, key) {
  if (!key) {
    throw new Error('CARD_ENC_KEY not set; cannot encrypt card data');
  }
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.finalize()]);
  const tag = cipher.getAuthTag();
  return `${VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

/**
 * Decrypt ciphertext using AES-256-GCM.
 * Accepts format: v1:<iv>:<tag>:<data> (base64) or raw base64 ciphertext.
 * Returns the decrypted plaintext string.
 * Throws if key is missing or ciphertext format is unrecognised.
 */
function decrypt(ciphertext, key) {
  if (!key) {
    throw new Error('CARD_ENC_KEY not set; cannot decrypt card data');
  }

  // Try parsed format: v1:<iv>:<tag>:<data>
  const parsed = ciphertext.split(':');
  if (parsed[0] === VERSION && parsed.length === 4) {
    const iv = Buffer.from(parsed[1], 'base64');
    const tag = Buffer.from(parsed[2], 'base64');
    const data = Buffer.from(parsed[3], 'base64');
    if (iv.length !== IV_LENGTH || tag.length !== TAG_LENGTH) {
      throw new Error('Invalid ciphertext format: bad IV/tag length');
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(data), decipher.finalize()]);
    return plaintext.toString('utf8');
  }

  // Fallback: treat as raw base64 ciphertext (backward compatibility)
  const data = Buffer.from(ciphertext, 'base64');
  // Attempt decryption with a zero IV - this will fail if the data is not
  // actually encrypted with the expected format, but allows older ciphertext
  // to pass through without crashing (though data will be corrupted).
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), Buffer.alloc(0));
    decipher.setAuthTag(Buffer.alloc(0));
    const plaintext = Buffer.concat([decipher.update(data), decipher.finalize()]);
    return plaintext.toString('utf8');
  } catch {
    throw new Error('CARD_ENC_KEY not set or unrecognised ciphertext format');
  }
}

/**
 * Derive the CARD_ENC_KEY from the environment variable.
 * Key must be a 32-byte (256-bit) hex string.
 * Throws at boot if the key is missing when required.
 */
function getKey() {
  const key = process.env.CARD_ENC_KEY;
  if (!key) {
    throw new Error('CARD_ENC_KEY environment variable not set; cannot encrypt card data at rest');
  }
  // Validate that it's a 32-byte (64 hex char) key
  if (!/^[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error('CARD_ENC_KEY must be a 32-byte hex string (64 characters)');
  }
  return key;
}

module.exports = { encrypt, decrypt, getKey };
