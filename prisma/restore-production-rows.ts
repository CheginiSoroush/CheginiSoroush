/**
 * restore-production-rows.ts — Task 94.
 *
 * The sandbox reset wiped db/custom.db; the local seed (49 projects) fell
 * behind production D1 (61 cards) where 12 rows exist only as auto-sync /
 * curated D1 rows. This script replays the LIVE /api/projects snapshot back
 * into the local SQLite so `prisma/gen-d1-seed.ts` can regenerate a complete,
 * production-equal d1-seed.sql.
 *
 * Additionally it upgrades the one auto-synced card whose Persian field was
 * filled with English README text ("all-maps-scraper-kit") with curated
 * bilingual copy, tags and icon — production gets the fix via the seed upsert
 * (auto-sync never overwrites non-empty description fields).
 *
 * Idempotent: upserts on slug. Re-runnable at any time.
 *
 * Input: /tmp/live-projects.json (curl https://imsoroush.ir/api/projects)
 * Run:   bun prisma/restore-production-rows.ts
 */
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dbPath = join(import.meta.dir, "..", "db", "custom.db");
const snapshotPath = "/tmp/live-projects.json";

type LiveRow = {
  id: string;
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
  views: number;
  order: number;
  createdAt: string;
};

/** Curated bilingual copy for the auto-synced scraper card. */
const CURATED: Record<
  string,
  Partial<Pick<LiveRow, "title" | "titleEn" | "description" | "descriptionEn" | "tags" | "icon">>
> = {
  "all-maps-scraper-kit": {
    title: "کیت اسکرپر نقشه‌ها",
    titleEn: "All Maps Scraper Kit",
    description:
      "اسکرپر لوکال گوگل‌مپس برای تولید لید — نوع کسب‌وکار و شهر را بگویید تا CSV آمادهٔ تماس تحویل بگیرید: تلفن، ایمیل، وب‌سایت، دسته، آدرس، امتیاز و تعداد نظر، به‌همراه لینک پروفایل‌های اینستاگرام، فیسبوک، لینکدین، تیک‌تاک، یوتیوب و ایکس. بدون کلید API و صددرصد روی دستگاه خودتان؛ موتور پایتونی دست‌ساز با کروم هدلس، وب UI و REST API مستند با OpenAPI و اسکیل آمادهٔ Claude Code برای اجرا با ایجنت.",
    descriptionEn:
      "A local Google Maps scraper for lead generation — name a business type and a city, get an outreach-ready CSV with phones, emails, websites, categories, ratings and social profile links (Instagram, Facebook, LinkedIn, TikTok, YouTube, X). No API keys, 100% on your own machine: a hand-rolled Python engine with headless Chrome, a local web UI, an OpenAPI-documented REST API and a Claude Code skill for agent-driven runs.",
    tags: ["Python", "Google Maps", "Scraper", "Lead Generation", "REST API"],
    icon: "🗺️",
  },
};

const db = new Database(dbPath);
const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as {
  projects: LiveRow[];
};

const stmt = db.prepare(`
  INSERT INTO Project ("id", "slug", "title", "titleEn", "repo", "demoUrl",
    "description", "descriptionEn", "category", "tags", "icon", "featured",
    "views", "order", "createdAt")
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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

for (const p of snapshot.projects) {
  const cur = CURATED[p.slug] ?? {};
  const existing = db
    .prepare(`SELECT id FROM Project WHERE slug = ?`)
    .get(p.slug) as { id: string } | null;

  stmt.run(
    existing?.id ?? p.id,
    p.slug,
    cur.title ?? p.title,
    cur.titleEn ?? p.titleEn,
    p.repo,
    p.demoUrl,
    cur.description ?? p.description,
    cur.descriptionEn ?? p.descriptionEn,
    p.category,
    JSON.stringify(cur.tags ?? p.tags),
    cur.icon ?? p.icon,
    p.featured ? 1 : 0,
    Number(p.views ?? 0),
    Number(p.order ?? 0),
    p.createdAt
  );
  if (existing) updated++;
  else inserted++;
}

const total = (db.prepare(`SELECT COUNT(*) AS c FROM Project`).get() as { c: number }).c;
console.log(`restore done: ${inserted} inserted, ${updated} updated, total projects = ${total}`);
db.close();
