import { and, eq } from "drizzle-orm";
import type { DrizzleD1 } from "../../db/client";
import { workspaceCredentials } from "../../db/schema";

export const CREDENTIAL_KINDS = [
  "RESEND_API_KEY",
  "RESEND_WEBHOOK_SECRET",
  "APIFY_TOKEN",
  "WEBHOOK_INGEST_SECRET",
] as const;

export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

const HEX_KEY_REGEX = /^[0-9a-fA-F]{64}$/;
const IV_LENGTH_BYTES = 12;

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (!HEX_KEY_REGEX.test(hex)) {
    throw new Error(
      "APP_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)",
    );
  }
  const buffer = new ArrayBuffer(32);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < 32; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function importAesGcmKey(
  keyHex: string,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const keyBytes = hexToBytes(keyHex);
  return crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

/**
 * Masks a secret for safe UI/API display, preserving at most a 3-char prefix
 * and 4-char suffix when long enough (e.g. "re_1234567890abcd" -> "re_••••••••abcd").
 */
export function maskSecret(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (trimmed.length <= 8) {
    return "••••••••";
  }
  return `${trimmed.slice(0, 3)}••••••••${trimmed.slice(-4)}`;
}

export async function encryptSecret(
  plaintext: string,
  keyHex: string,
): Promise<{ ciphertext: string; iv: string; maskedPreview: string }> {
  const key = await importAesGcmKey(keyHex, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(IV_LENGTH_BYTES)));
  const encoded = new TextEncoder().encode(plaintext);

  const encryptedBuffer = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoded,
  );

  return {
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
    iv: bytesToBase64(iv),
    maskedPreview: maskSecret(plaintext),
  };
}

export async function decryptSecret(
  ciphertext: string,
  iv: string,
  keyHex: string,
): Promise<string> {
  const key = await importAesGcmKey(keyHex, ["decrypt"]);
  const ivBytes = base64ToBytes(iv);
  if (ivBytes.length !== IV_LENGTH_BYTES) {
    throw new Error("Invalid IV length for AES-GCM decryption");
  }
  const cipherBytes = base64ToBytes(ciphertext);

  const decryptedBuffer = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: ivBytes },
    key,
    cipherBytes,
  );

  return new TextDecoder().decode(decryptedBuffer);
}

export async function getWorkspaceCredential(
  db: DrizzleD1,
  workspaceId: string,
  kind: CredentialKind,
  keyHex: string,
): Promise<string | null> {
  const [row] = await db
    .select({
      ciphertext: workspaceCredentials.ciphertext,
      iv: workspaceCredentials.iv,
    })
    .from(workspaceCredentials)
    .where(
      and(
        eq(workspaceCredentials.workspaceId, workspaceId),
        eq(workspaceCredentials.kind, kind),
      ),
    );

  if (!row) {
    return null;
  }

  return decryptSecret(row.ciphertext, row.iv, keyHex);
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function randomHex(byteLength = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function randomBase64Url(byteLength = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function sha256Base64Url(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToBase64(new Uint8Array(digest))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
