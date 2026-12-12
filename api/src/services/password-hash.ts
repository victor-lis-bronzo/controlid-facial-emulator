/**
 * Password hashing for `user_hash_password.fcgi`.
 *
 * The official documentation only specifies the contract: given a plain-text
 * password, return a hash plus the random salt used to produce it, and a
 * different salt (hence hash) on every call. The device's actual algorithm is
 * not published, so the emulator uses SHA-256 over `password + salt` (64 hex
 * characters, matching the documented example's shape) with a 32-character
 * random printable-ASCII salt. This is a documented divergence.
 */
import { createHash, randomInt } from 'node:crypto';

const SALT_LENGTH = 32;

/** A random printable-ASCII (0x21-0x7E) salt. */
export function generateSalt(): string {
  let salt = '';
  for (let i = 0; i < SALT_LENGTH; i += 1) {
    salt += String.fromCharCode(randomInt(0x21, 0x7f));
  }
  return salt;
}

/** SHA-256 hex digest of `password + salt`. */
export function hashWithSalt(password: string, salt: string): string {
  return createHash('sha256')
    .update(password + salt)
    .digest('hex');
}

/** Hash a plain-text password with a fresh random salt. */
export function hashPassword(password: string): { password: string; salt: string } {
  const salt = generateSalt();
  return { password: hashWithSalt(password, salt), salt };
}
