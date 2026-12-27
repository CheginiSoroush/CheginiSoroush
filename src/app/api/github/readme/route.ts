import { NextRequest, NextResponse } from "next/server";
import { GITHUB_HANDLE } from "@/lib/site-config";

/**
 * GET /api/github/readme?repo=owner/name
 *
 * Server-side README proxy for the project detail dialog. Fetches the raw
 * README from GitHub and returns plain markdown. The client renders it
 * with react-markdown — raw HTML is never executed.
 *
 * SECURITY: only PUBLIC repos owned by GITHUB_HANDLE are served. Private
 * repo names and curated summaries are shown on the site on purpose, but
 * full README content of private repos must never leave through here —
 * the server token can read them, so visibility is verified against the
 * GitHub API before the README is fetched. Private/other-owner repos get
 * a plain 404, indistinguishable from a missing repo.
 *
 * In-memory cache (30 min, bounded) keeps repeated dialog opens free of
 * GitHub calls.
 */

const MEMORY_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 100;

const globalForReadme = globalThis as unknown as {
  readmeCache?: Map<string, { content: string | null; at: number }>;
};
const cache = (globalForReadme.readmeCache ??= new Map());

const EXTERNAL_PREFIX = /^(https?:)?\/\//i;

/**
 * GitHub READMEs use repo-relative image/link URLs which would resolve
 * against imsoroush.ir and 404. Rewrite them to raw.githubusercontent.com
 * (HEAD = default branch). External, anchor, mailto and data URLs pass
 * through untouched. Handles both HTML (src=/href=) and markdown ](..) forms.
 */
function absolutize(markdown: string, repo: string): string {
  const base = `https://raw.githubusercontent.com/${repo}/HEAD/`;
  const ok = (url: string) =>
    !EXTERNAL_PREFIX.test(url) &&
    !url.startsWith("#") &&
    !url.startsWith("mailto:") &&
    !url.startsWith("data:") &&
    !url.includes("{{") &&
    !url.startsWith("$");

  const withBase = (url: string) =>
    `${base}${url.replace(/^\.\//, "").replace(/^\//, "")}`;

  return markdown
    .replace(/(src|href)=(["'])([^"']+)\2/g, (m, attr, quote, url) =>
      ok(url) ? `${attr}=${quote}${withBase(url)}${quote}` : m
    )
    .replace(/\]\(([^)\s]+)(\s+"[^"]*")?\)/g, (m, url, title = "") =>
      ok(url) ? `](${withBase(url)})${title}` : m
    );
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const repo = (searchParams.get("repo") ?? "").trim();

  // Strict allowlist: only "owner/name" with safe chars — this endpoint must
  // never become an open proxy to arbitrary URLs.
  if (!/^[A-Za-z0-9_.-]{1,60}\/[A-Za-z0-9_.-]{1,60}$/.test(repo)) {
    return NextResponse.json({ error: "invalid repo" }, { status: 400 });
  }

  // Only the site owner's repos; anything else is a plain 404.
  const owner = repo.slice(0, repo.indexOf("/"));
  if (owner.toLowerCase() !== GITHUB_HANDLE.toLowerCase()) {
    return NextResponse.json({ content: null }, { status: 404 });
  }

  const cached = cache.get(repo);
  if (cached && Date.now() - cached.at < MEMORY_TTL_MS) {
    return NextResponse.json(
      { content: cached.content, source: "cache" },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github.raw+json",
      "User-Agent": "imsoroush-portfolio",
    };
    const token = process.env.GITHUB_TOKEN;
    if (token) headers.Authorization = `Bearer ${token}`;

    // Verify the repo is public before touching its README. The token can
    // read private repos, so this check is the whole point of the endpoint
    // being safe to expose unauthenticated.
    const metaRes = await fetch(`https://api.github.com/repos/${repo}`, {
      headers: { ...headers, Accept: "application/vnd.github+json" },
      cache: "no-store",
    });
    if (!metaRes.ok) {
      return NextResponse.json({ content: null }, { status: 404 });
    }
    const meta = (await metaRes.json()) as { private?: boolean };
    if (meta.private !== false) {
      return NextResponse.json({ content: null }, { status: 404 });
    }

    const res = await fetch(`https://api.github.com/repos/${repo}/readme`, {
      headers,
      cache: "no-store",
    });

    const raw = res.ok ? await res.text() : null;
    // Rewrite repo-relative asset URLs before handing markdown to the client.
    const content = raw ? absolutize(raw, repo) : null;
    if (cache.size >= MAX_CACHE_ENTRIES) {
      // Evict oldest insertion to keep the cache bounded.
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(repo, { content, at: Date.now() });

    return NextResponse.json(
      { content, source: "live" },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("/api/github/readme error:", error);
    return NextResponse.json(
      { content: null, source: "error" },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
}
