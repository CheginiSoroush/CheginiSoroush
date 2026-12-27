import { createHash, timingSafeEqual } from "node:crypto";
import type { DataStore } from "./store-contract";
import { prismaStore } from "./prisma-store";
import { d1Store } from "./d1-store";

export type {
  AdminStats,
  ArticleRow,
  ContactMessageRow,
  ListMessagesOpts,
  ListProjectsOpts,
  ProjectRow,
  SnapshotTable,
  SubscriberRow,
  TopArticleRow,
  TopProjectRow,
} from "./types";
export type { DataStore } from "./store-contract";

/**
 * Runtime detection:
 *  - Cloudflare Workers reports navigator.userAgent === "Cloudflare-Workers"
 *  - Node/bun report "Node.js/…" / "Bun/…"
 *
 * In dev (Node), `getCloudflareContext()` is never called — the d1-store module
 * only imports it, which is side-effect free.
 */
export const isWorkersRuntime =
  typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";

export const store: DataStore = isWorkersRuntime ? d1Store : prismaStore;

/**
 * Shared admin key lookup. On Workers, OpenNext populates `process.env` from
 * the worker's vars/secrets, so this works in both runtimes.
 *
 * Fail-closed: there is deliberately NO fallback key. Without ADMIN_KEY in
 * the environment every admin request is rejected — a leaked source tree
 * must never grant panel access.
 */
export function adminKey(): string | undefined {
  const key = process.env.ADMIN_KEY;
  return typeof key === "string" && key.length > 0 ? key : undefined;
}

/**
 * Constant-time key comparison. Both sides are hashed first so
 * timingSafeEqual always sees equal-length buffers and the key length
 * itself does not leak through timing. node:crypto is available in both
 * runtimes (Workers via the nodejs_compat flag in wrangler.jsonc).
 */
function keysMatch(provided: string, expected: string): boolean {
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * Best-effort brute-force brake: after MAX_FAILURES wrong keys from one IP
 * inside WINDOW_MS, that IP is rejected for the rest of the window even
 * with the right key. In-memory only — on Workers each isolate has its
 * own map, so this slows guessing down rather than guaranteeing a global
 * limit. A correct key clears the IP's failure count.
 */
const MAX_FAILURES = 10;
const WINDOW_MS = 10 * 60 * 1000;
const failures = new Map<string, { count: number; firstAt: number }>();

function clientIp(request: Request): string {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

export function isAdminRequest(request: Request): boolean {
  const expected = adminKey();
  if (!expected) return false;
  const provided = request.headers.get("x-admin-key") ?? "";
  if (provided.length === 0) return false;

  const ip = clientIp(request);
  const now = Date.now();
  const record = failures.get(ip);
  if (record && now - record.firstAt < WINDOW_MS && record.count >= MAX_FAILURES) {
    return false;
  }

  if (keysMatch(provided, expected)) {
    failures.delete(ip);
    return true;
  }

  if (!record || now - record.firstAt >= WINDOW_MS) {
    failures.set(ip, { count: 1, firstAt: now });
  } else {
    record.count += 1;
  }
  // Keep the map bounded under distributed guessing.
  if (failures.size > 1000) {
    for (const [key, value] of failures) {
      if (now - value.firstAt >= WINDOW_MS) failures.delete(key);
    }
  }
  return false;
}
