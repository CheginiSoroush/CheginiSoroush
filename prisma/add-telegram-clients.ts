/**
 * One-off content sync (Task 92): restores local parity for the two D1-only
 * surgical rows (derafsh-vpn, donje) and adds the two new GitHub repos that
 * had no card yet — Xgram and cheetagram (both Telegram clients for Android).
 *
 * Sources:
 *   - derafsh-vpn / donje: verbatim rows from prisma/d1-seed.sql (Task 91).
 *   - Xgram / cheetagram: GitHub repo metadata (Nov–Dec 2026) + README.
 *
 * Idempotent — upserts on slug, safe to re-run.
 *
 * Run:  bun prisma/add-telegram-clients.ts
 */
import { Database } from "bun:sqlite";
import { join } from "node:path";

const dbPath = join(import.meta.dir, "..", "db", "custom.db");
const db = new Database(dbPath);

type NewProject = {
  slug: string;
  title: string;
  titleEn: string;
  repo: string;
  demoUrl: string | null;
  description: string;
  descriptionEn: string;
  category: string;
  tags: string[];
  icon: string;
  featured: boolean;
  order: number;
  id: string;
  createdAt: string;
};

const ROWS: NewProject[] = [
  // ── restore local parity with D1 (verbatim from prisma/d1-seed.sql) ──
  {
    id: "cmderafshvpn00000000000001a",
    slug: "derafsh-vpn",
    title: "درفش VPN",
    titleEn: "Derafsh VPN",
    repo: "CheginiSoroush/Derafsh-Vpn",
    demoUrl: null,
    description:
      "کلاینت VPN اندروید با اتصال یک‌ضربه‌ای — پشتیبانی از VMess، VLESS Reality، Trojan و Shadowsocks؛ رابط دوزبانهٔ فارسی/انگلیسی با Jetpack Compose و Material 3، سبک و سریع.",
    descriptionEn:
      "One-tap, fast VPN client for Android — VMess, VLESS Reality, Trojan and Shadowsocks, with a bilingual EN/FA Jetpack Compose (Material 3) interface. Light and fast.",
    category: "tools",
    tags: ["Kotlin", "Android", "Jetpack Compose", "VLESS Reality", "Shadowsocks"],
    icon: "🚩",
    featured: false,
    order: 1000,
    createdAt: "2026-11-03T06:00:00.000Z",
  },
  {
    id: "cmdonjelab0000000000000042",
    slug: "donje",
    title: "Donje",
    titleEn: "Donje",
    repo: "CheginiSoroush/Donje",
    demoUrl: null,
    description:
      "سندباکس وب مبتنی بر Next.js 16، Tailwind و shadcn/ui با لایه‌های state خودکار، مینی‌سرویس‌ها و گیت‌وی Caddy؛ آزمایشگاه شخصی برای پروتوتایپ سریع ایده‌ها.",
    descriptionEn:
      "A Next.js 16 + Tailwind + shadcn/ui web sandbox with layered agent-state automation, mini-services and a Caddy gateway — a personal rapid-prototyping lab.",
    category: "web",
    tags: ["TypeScript", "Next.js", "shadcn/ui", "Sandbox"],
    icon: "🧪",
    featured: false,
    order: 1000,
    createdAt: "2026-11-03T06:00:00.000Z",
  },
  // ── new cards: Xgram + cheetagram (missing from the catalog) ──
  {
    id: "cmxgramclient0000000000001a",
    slug: "xgram",
    title: "ایکس‌گرام",
    titleEn: "Xgram",
    repo: "CheginiSoroush/Xgram",
    demoUrl: "https://cheginisoroush.github.io/Xgram/",
    description:
      "کلاینت تلگرام مستقل و حریم‌خصوصی‌محور برای اندروید — حالت شبح، سیستم پلاگین، پراکسی‌های داخلی و بیش از ۱۰۰ قابلیت؛ به‌صورت پچ‌ست کاتلین روی کلاینت رسمی، با لندینگ اختصاصی.",
    descriptionEn:
      "An independent, privacy-first Telegram client for Android — ghost mode, a plugin system, built-in proxies and 100+ features; shipped as a Kotlin patchset on top of the official client, with a dedicated landing page.",
    category: "tools",
    tags: ["Kotlin", "Android", "Telegram", "Privacy", "Plugins"],
    icon: "👻",
    featured: false,
    order: 1001,
    createdAt: "2026-12-08T00:00:00.000Z",
  },
  {
    id: "cmcheetagram0000000000001a",
    slug: "cheetagram",
    title: "چیتاگرام",
    titleEn: "Cheetagram",
    repo: "CheginiSoroush/cheetagram",
    demoUrl: null,
    description:
      "کلاینت تلگرام سریع برای اندروید — دانلود ترتیبی ویدیوها در پس‌زمینه، رابط با هویت چیتا و کاوشگر سریع چت‌ها؛ فورک کلاینت رسمی تلگرام (نسخهٔ ۱۳.۲.۲ DrKLO) با مجوز GPL-2.0.",
    descriptionEn:
      "A fast Telegram client for Android — sequential background video downloads, a cheetah-branded UI and quick chat navigation; fork of Telegram for Android (DrKLO v13.2.2), GPL-2.0.",
    category: "tools",
    tags: ["Java", "Android", "Telegram", "Fork", "GPL-2.0"],
    icon: "🐆",
    featured: false,
    order: 1002,
    createdAt: "2026-12-08T00:00:00.000Z",
  },
];

const stmt = db.prepare(`
  INSERT INTO Project ("id", "slug", "title", "titleEn", "repo", "demoUrl", "description", "descriptionEn", "category", "tags", "icon", "featured", "views", "order", "createdAt")
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  ON CONFLICT("slug") DO UPDATE SET
    "title" = excluded."title",
    "titleEn" = excluded."titleEn",
    "repo" = excluded."repo",
    "demoUrl" = excluded."demoUrl",
    "description" = excluded."description",
    "descriptionEn" = excluded."descriptionEn",
    "category" = excluded."category",
    "tags" = excluded."tags",
    "icon" = excluded."icon",
    "featured" = excluded."featured",
    "order" = excluded."order"
`);

let inserted = 0;
let updated = 0;
for (const p of ROWS) {
  const existing = db.prepare(`SELECT id FROM Project WHERE slug = ?`).get(p.slug) as
    | { id: string }
    | null;
  stmt.run(
    p.id,
    p.slug,
    p.title,
    p.titleEn,
    p.repo,
    p.demoUrl,
    p.description,
    p.descriptionEn,
    p.category,
    JSON.stringify(p.tags),
    p.icon,
    p.featured ? 1 : 0,
    p.order,
    p.createdAt
  );
  if (existing) updated++;
  else inserted++;
}

const total = (db.prepare(`SELECT COUNT(*) AS c FROM Project`).get() as { c: number }).c;
console.log(`done: ${inserted} inserted, ${updated} updated, total projects = ${total}`);
db.close();
