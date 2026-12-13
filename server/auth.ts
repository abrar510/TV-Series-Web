import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { Database as SqlJsDatabase } from 'sql.js';
import { queryOne, queryAll, execute } from './db.js';

const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_LOGIN_ATTEMPTS = 5;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const PBKDF2_ITERATIONS = 100_000;

export interface AdminUser {
  id: string;
  email: string;
  display_name: string;
  role: string;
}

export interface SessionInfo {
  user: AdminUser;
  csrfToken: string;
}

export function generateId(prefix: string = 'id'): string {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function generateCsrfToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Perform dummy comparison to keep timing uniform
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const arr = new Uint8Array(hex.length / 2);
  for (let i = 0; i < arr.length; i++) {
    arr[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return arr;
}

// Web Crypto PBKDF2-SHA256 hashing (identical across Node.js & Cloudflare Workers)
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  const hashBytes = new Uint8Array(derivedBits);
  return `pbkdf2_sha256$${toHex(salt)}$${toHex(hashBytes)}`;
}

export async function comparePassword(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash) return false;
  if (storedHash.startsWith('pbkdf2_sha256$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const salt = fromHex(parts[1]);
    const expectedHex = parts[2];
    const keyMaterial = await globalThis.crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(password),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const saltCopy = new Uint8Array(salt.byteLength);
    saltCopy.set(salt);
    const derivedBits = await globalThis.crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: saltCopy,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256',
      },
      keyMaterial,
      256
    );
    const actualHex = toHex(new Uint8Array(derivedBits));
    return timingSafeEqualStr(actualHex, expectedHex);
  }

  // Legacy bcrypt hash support for existing databases
  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$') || storedHash.startsWith('$2y$')) {
    return bcrypt.compare(password, storedHash);
  }

  return false;
}

export function checkRateLimit(
  db: SqlJsDatabase,
  ip: string
): { allowed: boolean; remainingAttempts: number; retryAfterSec?: number } {
  const cutoff = new Date(Date.now() - RATE_LIMIT_WINDOW_MS).toISOString();
  execute(db, 'DELETE FROM login_attempts WHERE attempt_time < ?', [cutoff]);

  const attempts = queryAll<{ id: string; attempt_time: string }>(
    db,
    'SELECT id, attempt_time FROM login_attempts WHERE ip_address = ? AND attempt_time >= ? ORDER BY attempt_time DESC',
    [ip, cutoff]
  );

  if (attempts.length >= MAX_LOGIN_ATTEMPTS) {
    const oldest = new Date(attempts[attempts.length - 1].attempt_time).getTime();
    const retryAfterSec = Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - Date.now()) / 1000);
    return { allowed: false, remainingAttempts: 0, retryAfterSec: Math.max(1, retryAfterSec) };
  }

  return { allowed: true, remainingAttempts: MAX_LOGIN_ATTEMPTS - attempts.length };
}

export function recordFailedAttempt(db: SqlJsDatabase, ip: string): void {
  execute(db, 'INSERT INTO login_attempts (id, ip_address, attempt_time) VALUES (?, ?, ?)', [
    generateId('att'),
    ip,
    new Date().toISOString(),
  ]);
}

export function clearFailedAttempts(db: SqlJsDatabase, ip: string): void {
  execute(db, 'DELETE FROM login_attempts WHERE ip_address = ?', [ip]);
}

export function createSession(
  db: SqlJsDatabase,
  adminId: string,
  ip?: string,
  userAgent?: string
): { token: string; csrfToken: string } {
  const token = generateSessionToken();
  const csrfToken = generateCsrfToken();
  const id = generateId('sess');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_DURATION_MS).toISOString();

  // Prune expired sessions opportunistically
  execute(db, 'DELETE FROM admin_sessions WHERE expires_at <= ?', [now.toISOString()]);

  execute(
    db,
    'INSERT INTO admin_sessions (id, admin_id, token, csrf_token, ip_address, user_agent, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, adminId, token, csrfToken, ip || null, userAgent || null, expiresAt, now.toISOString()]
  );

  return { token, csrfToken };
}

export function validateSession(db: SqlJsDatabase, token: string): SessionInfo | null {
  if (!token) return null;
  const now = new Date().toISOString();

  const session = queryOne<{
    id: string;
    admin_id: string;
    csrf_token: string | null;
    expires_at: string;
    email: string;
    display_name: string;
    role: string;
  }>(
    db,
    `SELECT s.id, s.admin_id, s.csrf_token, s.expires_at, a.email, a.display_name, a.role
     FROM admin_sessions s
     JOIN admins a ON s.admin_id = a.id
     WHERE s.token = ? AND s.expires_at > ?`,
    [token, now]
  );

  if (!session) return null;

  let csrfToken = session.csrf_token;
  if (!csrfToken) {
    csrfToken = generateCsrfToken();
    execute(db, 'UPDATE admin_sessions SET csrf_token = ? WHERE id = ?', [csrfToken, session.id]);
  }

  return {
    user: {
      id: session.admin_id,
      email: session.email,
      display_name: session.display_name,
      role: session.role,
    },
    csrfToken,
  };
}

export function deleteSession(db: SqlJsDatabase, token: string): void {
  if (!token) return;
  execute(db, 'DELETE FROM admin_sessions WHERE token = ?', [token]);
}

export function deleteOtherSessions(db: SqlJsDatabase, adminId: string, keepToken: string): void {
  execute(db, 'DELETE FROM admin_sessions WHERE admin_id = ? AND token != ?', [adminId, keepToken]);
}

export function countAdmins(db: SqlJsDatabase): number {
  const res = queryOne<{ count: number }>(db, 'SELECT COUNT(*) as count FROM admins');
  return res ? res.count : 0;
}
