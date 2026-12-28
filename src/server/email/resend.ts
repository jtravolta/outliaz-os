import type { DrizzleD1 } from "../../db/client";
import { getWorkspaceCredential } from "../crypto/vault";
import { type Env, log } from "../env";

export interface ResendSendParams {
  fromName: string;
  fromEmail: string;
  replyTo: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  inReplyTo?: string | null;
  references?: string | null;
  unsubscribeUrl?: string;
  headers?: Record<string, string>;
}

export interface ResendSendResult {
  providerMessageId: string;
  messageIdHeader: string;
  mocked: boolean;
}

export interface ReceivedResendEmail {
  id: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string | null;
  receivedAt: string;
}

export interface MockSentEmail {
  workspaceId: string;
  from: string;
  replyTo: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  providerMessageId: string;
  messageIdHeader: string;
  sentAt: string;
}

export interface UnsubscribeTokenPayload {
  workspaceId: string;
  prospectId: string;
  email: string;
}

let mockSentCounter = 0;
const mockSentEmails: MockSentEmail[] = [];
const mockReceivedEmails = new Map<string, ReceivedResendEmail>();

export function getMockSentEmails(): MockSentEmail[] {
  return [...mockSentEmails];
}

export function clearMockSentEmails(): void {
  mockSentEmails.length = 0;
  mockSentCounter = 0;
  mockReceivedEmails.clear();
}

export function registerMockReceivedEmail(
  emailId: string,
  payload: Partial<ReceivedResendEmail> & {
    from: string;
    to: string[];
    subject: string;
    text: string;
  },
): void {
  mockReceivedEmails.set(emailId, {
    id: payload.id ?? emailId,
    from: payload.from,
    to: payload.to,
    subject: payload.subject,
    text: payload.text,
    html: payload.html ?? null,
    messageId: payload.messageId ?? `<${emailId}@inbound.resend.test>`,
    inReplyTo: payload.inReplyTo ?? null,
    references: payload.references ?? null,
    receivedAt: payload.receivedAt ?? new Date().toISOString(),
  });
}

function stripHeaderNewlines(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function formatFromHeader(fromName: string, fromEmail: string): string {
  const cleanEmail = stripHeaderNewlines(fromEmail);
  const cleanName = stripHeaderNewlines(fromName);
  if (!cleanName) {
    return cleanEmail;
  }
  if (/["<>(),;:@\\[\]]/.test(cleanName)) {
    const escaped = cleanName.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return `"${escaped}" <${cleanEmail}>`;
  }
  return `${cleanName} <${cleanEmail}>`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function textToHtml(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return "<p></p>";
  }
  const paragraphs = normalized.split(/\n{2,}/);
  return paragraphs
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br />")}</p>`)
    .join("\n");
}

function extractDomainFromEmail(email: string): string {
  const atIndex = email.lastIndexOf("@");
  if (atIndex === -1) return "outliaz.local";
  return email.slice(atIndex + 1).trim().toLowerCase() || "outliaz.local";
}

export function renderEmailTemplate(
  template: string,
  vars: Record<string, string | null | undefined>,
): string {
  return template.replace(
    /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
    (_match, key: string) => {
      const value = vars[key];
      return value === null || value === undefined ? "" : String(value);
    },
  );
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    return null;
  }
  const padded = input
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(input.length / 4) * 4, "=");
  try {
    const binary = atob(padded);
    const buffer = new ArrayBuffer(binary.length);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function computeHmacSha256Bytes(
  secret: string,
  message: string,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(message),
  );
  return new Uint8Array(sig);
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function resolveTrackingSecret(env: Env): string {
  if (env.TRACKING_SECRET && env.TRACKING_SECRET.trim().length > 0) {
    return env.TRACKING_SECRET;
  }
  if (env.BETTER_AUTH_SECRET && env.BETTER_AUTH_SECRET.trim().length > 0) {
    return `outliaz:unsubscribe:v1:auth:${env.BETTER_AUTH_SECRET}`;
  }
  if (env.APP_ENCRYPTION_KEY && env.APP_ENCRYPTION_KEY.trim().length > 0) {
    return `outliaz:unsubscribe:v1:vault:${env.APP_ENCRYPTION_KEY}`;
  }
  if (env.MOCK_PROVIDERS === "true") {
    return "outliaz:unsubscribe:v1:mock";
  }
  throw new Error("TRACKING_SECRET is not configured");
}

export async function signUnsubscribeToken(
  payload: UnsubscribeTokenPayload,
  secret: string,
): Promise<string> {
  const encodedPayload = bytesToBase64Url(
    new TextEncoder().encode(
      JSON.stringify({
        workspaceId: payload.workspaceId,
        prospectId: payload.prospectId,
        email: payload.email.trim().toLowerCase(),
      }),
    ),
  );
  const sigBytes = await computeHmacSha256Bytes(secret, encodedPayload);
  const encodedSig = bytesToBase64Url(sigBytes);
  return `${encodedPayload}.${encodedSig}`;
}

export async function verifyUnsubscribeToken(
  token: string,
  secret: string,
): Promise<UnsubscribeTokenPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }

  const [encodedPayload, encodedSig] = parts;
  const providedSig = base64UrlToBytes(encodedSig);
  if (!providedSig) {
    return null;
  }

  const expectedSig = await computeHmacSha256Bytes(secret, encodedPayload);
  if (!timingSafeEqualBytes(providedSig, expectedSig)) {
    return null;
  }

  const payloadBytes = base64UrlToBytes(encodedPayload);
  if (!payloadBytes) {
    return null;
  }

  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Record<
      string,
      unknown
    >;
    if (
      typeof parsed.workspaceId !== "string" ||
      !parsed.workspaceId.trim() ||
      typeof parsed.prospectId !== "string" ||
      !parsed.prospectId.trim() ||
      typeof parsed.email !== "string" ||
      !parsed.email.trim()
    ) {
      return null;
    }
    return {
      workspaceId: parsed.workspaceId,
      prospectId: parsed.prospectId,
      email: parsed.email.trim().toLowerCase(),
    };
  } catch {
    return null;
  }
}

async function resolveWorkspaceResendApiKey(
  env: Env,
  db: DrizzleD1,
  workspaceId: string,
): Promise<string> {
  if (!env.APP_ENCRYPTION_KEY) {
    throw new Error("APP_ENCRYPTION_KEY is not configured");
  }
  const key = await getWorkspaceCredential(
    db,
    workspaceId,
    "RESEND_API_KEY",
    env.APP_ENCRYPTION_KEY,
  );
  if (!key) {
    throw new Error("Workspace RESEND_API_KEY credential is not configured");
  }
  return key;
}

export async function sendResendEmail(
  env: Env,
  db: DrizzleD1,
  workspaceId: string,
  params: ResendSendParams,
): Promise<ResendSendResult> {
  const from = formatFromHeader(params.fromName, params.fromEmail);
  const replyTo = stripHeaderNewlines(params.replyTo);
  const to = stripHeaderNewlines(params.to);
  const subject = stripHeaderNewlines(params.subject);
  const text = params.text;
  const html = params.html && params.html.trim().length > 0
    ? params.html
    : textToHtml(text);

  const headers: Record<string, string> = {};
  if (params.headers) {
    for (const [k, v] of Object.entries(params.headers)) {
      headers[stripHeaderNewlines(k)] = stripHeaderNewlines(v);
    }
  }
  if (params.inReplyTo) {
    headers["In-Reply-To"] = stripHeaderNewlines(params.inReplyTo);
  }
  if (params.references) {
    headers["References"] = stripHeaderNewlines(params.references);
  }
  if (params.unsubscribeUrl) {
    const cleanUrl = stripHeaderNewlines(params.unsubscribeUrl);
    headers["List-Unsubscribe"] = `<${cleanUrl}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }

  if (env.MOCK_PROVIDERS === "true") {
    mockSentCounter += 1;
    const providerMessageId = `re_mock_${String(mockSentCounter).padStart(6, "0")}`;
    const senderDomain = extractDomainFromEmail(params.fromEmail);
    const messageIdHeader = `<${providerMessageId}@${senderDomain}>`;

    mockSentEmails.push({
      workspaceId,
      from,
      replyTo,
      to,
      subject,
      text,
      html,
      headers,
      providerMessageId,
      messageIdHeader,
      sentAt: new Date().toISOString(),
    });

    log("info", "email.resend.mock_sent", {
      workspaceId,
      providerMessageId,
      to,
      from,
    });

    return {
      providerMessageId,
      messageIdHeader,
      mocked: true,
    };
  }

  const apiKey = await resolveWorkspaceResendApiKey(env, db, workspaceId);

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [to],
      reply_to: replyTo,
      subject,
      text,
      html,
      headers,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    log("error", "email.resend.send_failed", {
      workspaceId,
      status: response.status,
      error: errText.slice(0, 500),
    });
    throw new Error(
      `Resend API send failed (${response.status}): ${errText.slice(0, 300)}`,
    );
  }

  const data = (await response.json()) as { id?: string };
  if (!data.id) {
    throw new Error("Resend API response missing message id");
  }

  const senderDomain = extractDomainFromEmail(params.fromEmail);
  const messageIdHeader = `<${data.id}@${senderDomain}>`;

  return {
    providerMessageId: data.id,
    messageIdHeader,
    mocked: false,
  };
}

function getHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  name: string,
): string | null {
  if (!headers) return null;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && typeof v === "string" && v.trim()) {
      return v.trim();
    }
  }
  return null;
}

export async function fetchReceivedResendEmail(
  env: Env,
  db: DrizzleD1,
  workspaceId: string,
  emailId: string,
): Promise<ReceivedResendEmail> {
  if (env.MOCK_PROVIDERS === "true") {
    const mocked = mockReceivedEmails.get(emailId);
    if (!mocked) {
      throw new Error(`Mock received Resend email not found: ${emailId}`);
    }
    return mocked;
  }

  const apiKey = await resolveWorkspaceResendApiKey(env, db, workspaceId);
  const response = await fetch(
    `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    },
  );

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    log("error", "email.resend.receiving_fetch_failed", {
      workspaceId,
      emailId,
      status: response.status,
      error: errText.slice(0, 500),
    });
    throw new Error(
      `Resend Receiving API failed (${response.status}): ${errText.slice(0, 300)}`,
    );
  }

  const data = (await response.json()) as {
    id?: string;
    from?: string;
    to?: string | string[];
    subject?: string;
    text?: string | null;
    html?: string | null;
    message_id?: string | null;
    in_reply_to?: string | null;
    references?: string | null;
    headers?: Record<string, string>;
    created_at?: string;
  };

  const toList = Array.isArray(data.to)
    ? data.to
    : typeof data.to === "string" && data.to.trim()
      ? [data.to.trim()]
      : [];

  return {
    id: data.id ?? emailId,
    from: data.from ?? "",
    to: toList,
    subject: data.subject ?? "",
    text: data.text ?? "",
    html: data.html ?? null,
    messageId:
      data.message_id ??
      getHeaderCaseInsensitive(data.headers, "message-id"),
    inReplyTo:
      data.in_reply_to ??
      getHeaderCaseInsensitive(data.headers, "in-reply-to"),
    references:
      data.references ??
      getHeaderCaseInsensitive(data.headers, "references"),
    receivedAt: data.created_at ?? new Date().toISOString(),
  };
}
