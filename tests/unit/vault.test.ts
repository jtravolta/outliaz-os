import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
} from "../../src/server/crypto/vault";

const VALID_KEY_HEX =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const OTHER_KEY_HEX =
  "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

describe("AES-256-GCM credential vault", () => {
  it("encrypts and decrypts secrets round-trip with a 32-byte hex key", async () => {
    const plaintext = "re_live_super_secret_token_987654321";
    const encrypted = await encryptSecret(plaintext, VALID_KEY_HEX);

    expect(encrypted.ciphertext).toBeTruthy();
    expect(encrypted.iv).toBeTruthy();
    expect(encrypted.ciphertext).not.toContain(plaintext);
    expect(encrypted.maskedPreview).toBe("re_••••••••4321");

    const decrypted = await decryptSecret(
      encrypted.ciphertext,
      encrypted.iv,
      VALID_KEY_HEX,
    );
    expect(decrypted).toBe(plaintext);
  });

  it("produces unique random IVs and ciphertexts for identical plaintexts", async () => {
    const plaintext = "apify_api_identical_value_1234";
    const first = await encryptSecret(plaintext, VALID_KEY_HEX);
    const second = await encryptSecret(plaintext, VALID_KEY_HEX);

    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
  });

  it("rejects decryption when given a different key", async () => {
    const encrypted = await encryptSecret(
      "whsec_very_secret_signing_key",
      VALID_KEY_HEX,
    );

    await expect(
      decryptSecret(encrypted.ciphertext, encrypted.iv, OTHER_KEY_HEX),
    ).rejects.toThrow();
  });

  it("throws when encryption key length or format is invalid", async () => {
    await expect(encryptSecret("re_1234567890", "short")).rejects.toThrow();
    await expect(
      encryptSecret("re_1234567890", "z".repeat(64)),
    ).rejects.toThrow();
    await expect(
      decryptSecret("AAAA", "BBBB", "0123456789abcdef"),
    ).rejects.toThrow();
  });

  it("masks secrets preserving prefix and last 4 characters", () => {
    expect(maskSecret("re_1234567890abcd")).toBe("re_••••••••abcd");
    expect(maskSecret("short")).toBe("••••••••");
  });
});
