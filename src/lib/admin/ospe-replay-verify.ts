import { createHash } from "node:crypto";

/**
 * Bounded, uncertainty-safe byte check for an OSPE bulk replay (R2 / #25 C3).
 *
 * A replay may report success only when the stored object is proven to be the
 * same bytes as the request's image. The check streams the stored object into
 * SHA-256 (never buffering it), enforces the size the database row declares,
 * and has a hard timeout. Every uncertain outcome is "unverified" — the caller
 * must then neither report success nor allocate, upload or delete anything.
 * No key, URL or presigned link is ever returned.
 */
export const OSPE_REPLAY_READ_TIMEOUT_MS = 15_000;

export type OspeReplayBytesResult = "match" | "mismatch" | "unverified";

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function verifyStoredOspeImageBytes(options: {
  fetchStream: (o: { key: string; signal: AbortSignal }) => Promise<Response | { error: string }>;
  key: string;
  /** Size recorded on the authorized database row (must equal the upload size). */
  expectedSize: number;
  expectedSha256: string;
  maxBytes: number;
  timeoutMs?: number;
}): Promise<OspeReplayBytesResult> {
  const { expectedSize, maxBytes } = options;
  if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0 || expectedSize > maxBytes) {
    return "unverified";
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? OSPE_REPLAY_READ_TIMEOUT_MS);
  try {
    const res = await options.fetchStream({ key: options.key, signal: controller.signal });
    if (!res || "error" in res || res.status !== 200 || !res.body) return "unverified";
    const declared = res.headers.get("content-length");
    if (declared !== null && Number(declared) !== expectedSize) {
      await res.body.cancel().catch(() => undefined);
      return "unverified";
    }
    const hash = createHash("sha256");
    const reader = res.body.getReader();
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > expectedSize) {
        controller.abort();
        await reader.cancel().catch(() => undefined);
        return "unverified";
      }
      hash.update(value);
    }
    if (total !== expectedSize) return "unverified";
    return hash.digest("hex") === options.expectedSha256 ? "match" : "mismatch";
  } catch {
    return "unverified";
  } finally {
    clearTimeout(timer);
  }
}
