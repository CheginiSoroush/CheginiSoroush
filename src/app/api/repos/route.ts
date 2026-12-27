import { NextResponse } from "next/server";
import { store } from "@/lib/store";
import { GITHUB_HANDLE } from "@/lib/site-config";
import { CURATED_DEMOS } from "@/lib/demo-urls";
import type { GitHubRepo } from "@/lib/types";

/**
 * /api/repos — Soroush's GitHub repositories — public AND private.
 *
 * Private repositories are fetched through an authenticated
 * `GET /user/repos?visibility=all` call using GITHUB_TOKEN (they are being
 * open-sourced over time). The token lives only on the server; the client
 * just receives repo metadata.
 *
 * GitHub's REST API is aggressively rate-limited (60 req/h per IP). Strategy:
 *   1. In-memory cache, fresh for 10 minutes.
 *   2. Live GitHub fetch (authenticated when GITHUB_TOKEN exists) → persisted
 *      to the RepoSnapshot table so data survives server restarts.
 *   3. DB snapshot (stale, flagged) → 4. built-in seed of all 55 repos.
 */

const GITHUB_USER = GITHUB_HANDLE;
const MEMORY_TTL_MS = 10 * 60 * 1000;

type ReposPayload = {
  repos: GitHubRepo[];
  source: "live" | "db" | "seed";
  includesPrivate: boolean;
  fetchedAt: number;
};

type Cache = {
  data: ReposPayload | null;
  inflight: Promise<ReposPayload> | null;
};

const globalForRepos = globalThis as unknown as { reposCache?: Cache };
const cache: Cache = (globalForRepos.reposCache ??= { data: null, inflight: null });

/**
 * Curated bilingual descriptions for repos that ship without a GitHub
 * description (most private ones) — sourced from the original site's project
 * catalog. Keys are lowercased repo names. `en` fills `description`, `fa`
 * fills `descriptionFa`; existing GitHub descriptions win for their language.
 */
const REPO_META: Record<string, { en?: string | null; fa?: string | null }> = {
    "3d-cosmic-earth": { en: "An Earth sphere generated entirely from math (Simplex Noise) and custom Three.js shaders, with no image textures.", fa: "خلق کره زمین با استفاده از ریاضیات (Simplex Noise) و شیدرنویسی سفارشی در Three.js بدون استفاده از عکس." },
    "aiflash": { en: "Multimodal Telegram assistant powered by Google Gemini, built serverless on Cloudflare Workers.", fa: "دستیار تلگرامی چندوجهی متصل به Google Gemini، توسعه یافته بر بستر Cloudflare Workers بدون سرور." },
    "aiflash-showcase-web": { en: "Showcase website for the AiFlash AI Telegram bot \u2014 features, demos and setup guides.", fa: "وب‌سایت معرفی ربات هوش مصنوعی AiFlash \u2014 قابلیت‌ها، دمو و راهنمای راه‌اندازی." },
    "android": { en: "Android experiments and mobile playground.", fa: "آزمایش‌های اندروید و زمین بازی موبایلی." },
    "aramia-cbt-app": { en: "Psychology web app for stress management, featuring LocalStorage persistence, Chart.js charts, and mindfulness tools.", fa: "وب‌اپلیکیشن روان‌شناسی برای مدیریت استرس مجهز به LocalStorage، نمودارهای Chart.js و ابزارهای ذهن‌آگاهی." },
    "argus-vpn-landing": { en: "Modern dark design with GSAP scroll animations, an interactive CSS mockup, and a 3D globe.", fa: "طراحی مدرن و تاریک با انیمیشن‌های اسکرول GSAP، ماک‌آپ تعاملی CSS و کره زمین سه‌بعدی." },
    "atomic-habits-interactive": { en: "A visual JavaScript simulation of behavioral psychology and the compounding effect \u2014 exploring the four-stage habit loop and the impact of 1% daily growth.", fa: "شبیه‌سازی بصری روانشناسی رفتار و اثر مرکب با جاوااسکریپت؛ کشف چرخه چهار مرحله‌ای عادت و تأثیر رشد ۱ درصدی روزانه." },
    "audio-queue-telegram-bot": { en: "Music publishing automation for Telegram channels with a serverless architecture, dynamic scheduling, and a D1 database.", fa: "اتوماسیون انتشار موسیقی در کانال‌های تلگرامی با معماری Serverless، مجهز به زمان‌بندی پویا و دیتابیس D1." },
    "aurora-vpn-landing": { en: "Modern glassmorphism design with dynamic background animations and interactive scrolling in vanilla JavaScript.", fa: "طراحی مدرن شیشه‌ای با انیمیشن‌های پس‌زمینه پویا و اسکرول تعاملی با جاوااسکریپت خالص." },
    "cheginisoroush": { en: "GitHub profile README — the landing page of this account.", fa: "ریپازیتوری پروفایل گیت‌هاب — ویترین اصلی این اکانت." },
    "cinematic-solar-system-3d": { en: "Fully 3D, realistic simulation powered by Three.js, with NASA textures and post-processing effects.", fa: "شبیه‌سازی کاملاً سه‌بعدی و واقع‌گرایانه با موتور قدرتمند Three.js، تکسچرهای ناسا و افکت‌های Post-Processing." },
    "cloudflare-self-destruct": { en: "Serverless version of the Self-Destruct bot on Cloudflare, using one-minute CRON jobs to destroy messages automatically.", fa: "نسخه Serverless ربات Self-Destruct در کلودفلر، مجهز به CRON Jobs یک دقیقه‌ای برای نابودی خودکار پیام‌ها." },
    "cloudflare-telegram-bot": { en: "Telegram bot with a serverless architecture on Cloudflare Workers, backed by a D1 database, KV storage, and rate limiting.", fa: "ربات تلگرامی با معماری بدون سرور روی Cloudflare Workers، مجهز به دیتابیس D1، سیستم KV و Rate Limiting." },
    "configtochannel": { en: "Serverless engine for extracting, managing, and smartly scheduling V2Ray config delivery across multiple Telegram channels.", fa: "موتور Serverless برای استخراج، مدیریت و زمان‌بندی هوشمندِ ارسال کانفیگ‌های V2Ray به چندین کانال تلگرامی." },
    "cpp-calculator": { en: "A simple but smart C++ CLI calculator — double arithmetic, input validation, divide-by-zero guards and a run-until-quit loop — built as a clean exercise in error handling and control flow.", fa: "ماشین‌حساب ساده اما هوشمند خط فرمان با ++C — اعداد اعشاری، اعتبارسنجی ورودی، جلوگیری از تقسیم بر صفر و حلقه‌ی اجرای مداوم؛ تمرینی تمیز در مدیریت خطا و ساختارهای کنترلی." },
    "dev-portfolio-3d": { en: "Professional personal template with glassmorphism design, a career timeline, and an interactive Three.js background.", fa: "قالب شخصی حرفه‌ای با طراحی شیشه‌ای (Glassmorphism)، تایم‌لاین مسیر شغلی و پس‌زمینه تعاملی Three.js." },
    "fashion-everyday": { en: "Modern, minimal design using advanced SVG filter techniques to create dynamic typography effects.", fa: "طراحی مدرن و مینیمال با استفاده از تکنیک‌های پیشرفته فیلترهای SVG برای خلق افکت‌های تایپوگرافی پویا." },
    "fashionable-3d-experience": { en: "Three.js and GSAP combined to build an interactive landing page with depth along the Z-axis.", fa: "ترکیب جادویی Three.js و GSAP برای خلق یک لندینگ‌پیج تعاملی در عمق فضای سه‌بعدی (Z-Axis)." },
    "fix-network": { en: "Automated, bilingual Bash tool for fixing DNS issues, cleaning up proxies, and resetting the network.", fa: "اسکریپت ساده برای تعمیر مشکلات شبکه لینوکس بعد از قطع شدن VPN." },
    "flash-panel": { en: "High-performance serverless proxy panel for Cloudflare Workers — VLESS, Trojan and WARP with a rewritten protocol core (zero-copy parsing, cached auth, anti-stampede KV cache), ETag subscriptions 94% smaller, login rate-limiting and full Telegram-bot control.", fa: "پنل پراکسی پرسرعت و بدون‌سرور برای Cloudflare Workers — VLESS و Trojan و WARP با هسته‌ی کاملاً بازنویسی‌شده (پارس بدون کپی، کش احراز هویت، جلوگیری از stampede)، اشتراک‌های ۹۴٪ کوچک‌تر با ETag، محدودسازی ورود و کنترل کامل با ربات تلگرام." },
    "flash-wizard": { en: "Browser-based one-click deployment wizard for Flash Panel — creates KV storage, uploads the worker and attaches your custom domain in about 60 seconds. Your API token never leaves the browser; Persian RTL interface built in.", fa: "ویزارد نصب یک‌کلیکی Flash Panel داخل مرورگر — ساخت KV، آپلود ورکر و اتصال دامنه‌ی اختصاصی در حدود ۶۰ ثانیه. توکن API هرگز از مرورگر خارج نمی‌شود و رابط فارسی راست‌چین دارد." },
    "gemini-telegram-worker": { en: "Google Gemini AI bot deployed on Cloudflare Workers — serverless and free-tier friendly.", fa: "ربات هوش مصنوعی گوگل گِمینی روی Cloudflare Workers — بدون سرور و مناسب پلن رایگان." },
    "ghost-curator-telegram-bot": { en: "Smart channel-admin tool for saving and auto-cleaning text and publishing scheduled content on Telegram.", fa: "ابزار هوشمند ادمین کانال برای ذخیره، پاکسازی خودکار متن‌ها و ارسال زمان‌بندی‌شده محتوا در تلگرام." },
    "gitpedia-interactive": { en: "Interactive encyclopedia of Git commands with a built-in terminal simulator for live command execution and output.", fa: "دانشنامه تعاملی دستورات گیت مجهز به شبیه‌ساز ترمینال داخلی برای اجرای زنده و نمایش خروجی کدها." },
    "heartadminbot": { en: "Serverless system for centrally managing dozens of Telegram bots that auto-register reactions in channels, built on Cloudflare D1.", fa: "سیستم Serverless برای مدیریت متمرکز ده‌ها ربات تلگرامی جهت ثبت خودکار ری‌اکشن در کانال‌ها با Cloudflare D1." },
    "kv-dumper": { en: "Serverless Telegram content-queue bot on Cloudflare Workers — queues photos, videos and captioned text in D1, then drip-publishes them with a 10-second delay (background waitUntil) to dodge flood limits, plus an admin panel with queue stats and one-tap purge.", fa: "ربات صف‌بندی محتوای تلگرام روی Cloudflare Workers — عکس، ویدیو و متن با کپشن را در D1 صف می‌کند و با فاصله‌ی ۱۰ ثانیه‌ای در پس‌زمینه منتشر می‌کند تا از محدودیت‌های تلگرام رد نشود؛ به‌همراه پنل مدیریت با آمار صف و پاکسازی فوری." },
    "linux-cheat-sheet": { en: "Fast, interactive reference for common CLI commands with live search and quick copy.", fa: "یک مرجع سریع و تعاملی برای دستورات پرکاربرد خط فرمان (CLI) با قابلیت جستجوی زنده و کپی سریع." },
    "luxe": { en: "Modern luxury-product UI with a dynamic shopping cart and product filtering built on Bootstrap 5.", fa: "رابط کاربری مدرن محصولات لوکس، مجهز به سبد خرید داینامیک و فیلتر محصولات با Bootstrap 5." },
    "media-pack-telegram-bot": { en: "Cloud serverless bot for managing media, cleaning captions, and auto-publishing photo and video albums at peak hours.", fa: "ربات ابری (Serverless) برای مدیریت، پاکسازی کپشن‌ها و انتشار خودکار آلبوم‌های عکس و ویدیو در ساعات طلایی." },
    "membership-button-builder-telegram-bot": { en: "Serverless Telegram bot built on Cloudflare Workers with a D1 database to manage premium posts gated by channel membership.", fa: "توسعه یک ربات Serverless با Cloudflare Workers و دیتابیس D1 برای مدیریت پست‌های ویژه با شرط عضویت." },
    "microservices-vs-monolith": { en: "Interactive visual tool built with Chart.js that recommends the best software architecture based on project needs.", fa: "یک ابزار تعاملی و بصری با Chart.js برای پیشنهاد بهترین معماری نرم‌افزار بر اساس نیازهای پروژه." },
    "my_valentine_site": { en: "A playful, interactive JavaScript page where the 'No' button cleverly escapes the user's cursor!", fa: "یک صفحه وب تعاملی و فان با جاوااسکریپت که در آن دکمه «خیر» به صورت هوشمند از دست کاربر فرار می‌کند!" },
    "obsidian": { en: "Personal Obsidian vault — notes and knowledge base, synced via obsidian-sync-scripts.", fa: "خزانه شخصی Obsidian — یادداشت‌ها و پایگاه دانش؛ با obsidian-sync-scripts همگام می‌شود." },
    "obsidian-project-quest": { en: null, fa: "🦉 پروژه‌هات رو بازی کن! قالب دوزبانه (فا/EN) اوبسیدین به سبک دولینگو — XP، استریک، سطح، نشان و داشبورد زنده." },
    "obsidian-sync-scripts": { en: null, fa: "⚡ یک اسکریپت Bash، سه پلتفرم. همگام‌سازی جاافتاده Obsidian با گیت‌هاب — بکاپ تأییدشده، ترمیم اتمیک، گیت خودترمیم. Termux · Linux · macOS" },
    "opencv-face-detection": { en: "Command-line Python script for smart face detection in images using the Haar Cascade algorithm.", fa: "اسکریپت پایتون مبتنی بر خط فرمان برای تشخیص هوشمند چهره در تصاویر با استفاده از الگوریتم Haar Cascade." },
    "opencv-image-blender": { en: "Python CLI script for combining and blending two images with transparency control.", fa: "اسکریپت خط فرمان (CLI) پایتون برای ترکیب و ادغام (Blending) دو تصویر با کنترل شفافیت." },
    "overcoming-laziness-roadmap": { en: "An interactive web app built on behavioral psychology and habit engineering \u2014 a 30-day program for beating laziness, centered on the Two-Minute Rule.", fa: "یک وب‌اپلیکیشن تعاملی بر پایه روانشناسی رفتار و مهندسی عادت‌ها؛ برنامه ۳۰ روزه‌ای برای غلبه بر تنبلی با تمرکز بر قانون ۲ دقیقه‌ای." },
    "persian-gemini-telegram-bot": { en: "Telegram bot connected to Google's AI, offering smart chat, OCR text extraction from images, and an admin panel.", fa: "ربات تلگرامی متصل به هوش مصنوعی گوگل با قابلیت چت هوشمند، استخراج متن از تصویر (OCR) و پنل مدیریت." },
    "portfolio-nebula-theme": { en: "Dark, modern personal template with an interactive Three.js background, typewriter effects, and GSAP animations.", fa: "یک قالب شخصی تاریک و مدرن با پس‌زمینه تعاملی Three.js، افکت‌های تایپ‌رایتر و انیمیشن‌های GSAP." },
    "projdump": { en: "Dumps an entire codebase — directory tree, sources and stats — into a single Markdown, XML or JSON file sized to your token budget, ready to paste into Claude, ChatGPT, DeepSeek or Gemini. 100% local, no dependencies beyond bash; the v2 batch scanner is 7–25× faster.", fa: "کل کدبیس — درخت پروژه، سورس‌ها و آمار — را در یک فایل Markdown/XML/JSON هم‌اندازه‌ی بودجه‌ی توکن مدل می‌ریزد تا مستقیم به Claude و ChatGPT و Gemini بدهی. صددرصد لوکال و بدون وابستگی جز Bash؛ اسکنر دسته‌ای نسخه ۲، ۷ تا ۲۵ برابر سریع‌تر است." },
    "proxy-config-bot": { en: "Network resource distribution system on Cloudflare Workers with a D1 database, forced membership, and automatic updates.", fa: "سیستم توزیع منابع شبکه مبتنی بر Cloudflare Workers، مجهز به دیتابیس D1، عضویت اجباری و آپدیت خودکار." },
    "realistic-earth-webgl": { en: "Realistic Earth rendering with Three.js, high-resolution textures, and dynamic lighting.", fa: "رندرینگ واقع‌گرایانه کره زمین با استفاده از Three.js، تکسچرهای با وضوح بالا و نورپردازی دینامیک." },
    "smart-fitness-planner": { en: "Interactive sports-science web app \u2014 the high-reps vs low-reps weightlifting debate, visualized.", fa: "وب‌اپ تعاملی علوم ورزشی \u2014 جدال علمی تکرار بالا یا پایین در وزنه‌زنی، به زبان تصویر." },
    "soroush-website": { en: "The previous generation of imsoroush.ir — original static personal website.", fa: "نسل قبلی imsoroush.ir — وب‌سایت شخصی استاتیک قدیمی." },
    "stepstyle": { en: "Modern Bootstrap 5 UI with a product filtering system and dynamic JavaScript product rendering.", fa: "رابط کاربری مدرن با Bootstrap 5، مجهز به سیستم فیلترینگ و رندرینگ داینامیک محصولات جاوااسکریپت." },
    "style-plus-ecommerce-ui": { en: "Advanced, responsive e-commerce UI with features such as stories, a spin-the-wheel game, and a dynamic cart.", fa: "رابط کاربری پیشرفته و واکنش‌گرای فروشگاهی با امکاناتی نظیر استوری، گردونه شانس و سبد خرید پویا." },
    "telegram-bot-boilerplate": { en: "Standard boilerplate for rapidly building Telegram bots with Python (Asyncio) and structured logging.", fa: "ساختار اولیه و استاندارد (Boilerplate) برای توسعه سریع ربات‌های تلگرامی با پایتون (Asyncio) و سیستم لاگینگ." },
    "telegram-channel-manager-bot": { en: "Python bot for channel moderation with RegEx-based automatic text cleanup and a two-step approval system.", fa: "ربات پایتونی برای پایش، پاکسازی خودکار متون با RegEx و سیستم تاییدیه دو مرحله‌ای برای مدیریت کانال." },
    "telegram-temp-file-bot": { en: "Python bot that generates time-limited download links, with forced membership and automatic deletion of files from the user's chat.", fa: "ربات پایتونی برای ایجاد لینک‌های دانلود زمان‌دار، با قابلیت عضویت اجباری و حذف خودکار فایل‌ها از چت کاربر." },
    "threejs-solar-system": { en: "Fully interactive simulation built with Three.js, featuring cinematic Bloom & Lensflare effects and NASA textures.", fa: "شبیه‌سازی کاملاً تعاملی با موتور قدرتمند Three.js، افکت‌های سینمایی (Bloom & Lensflare) و تکسچرهای ناسا." },
    "ubuntu-optimizer": { en: "All-in-one Ubuntu optimization, app-management and repair toolkit — 23 interactive menu tools, 60+ CLI options, honest dry-run previews and one-command undo. Ships laptop/server profiles, a machine-readable JSON system report, and smart tar.gz installs with automatic dependency resolution.", fa: "جعبه‌ابزار همه‌کاره‌ی بهینه‌سازی، مدیریت اپلیکیشن و تعمیر اوبونتو — ۲۳ ابزار منوی تعاملی، بیش از ۶۰ گزینه‌ی CLI، پیش‌نمایش dry-run صادقانه و برگرداندن تغییرات با یک دستور. پروفایل آماده برای لپ‌تاپ و سرور، گزارش سیستمی JSON و نصب هوشمند tar.gz با تشخیص خودکار وابستگی‌ها." },
    "unsplashphotos": { en: "Serverless Telegram bot using CRON jobs to fetch high-quality images from the Unsplash API and publish them on a schedule.", fa: "ربات سرورلس تلگرام مجهز به CRON Jobs برای دریافت تصاویر باکیفیت از Unsplash API و انتشار زمان‌بندی‌شده." },
    "vampsole-website": { en: "Creative, interactive e-commerce UI with a horror theme, advanced CSS animations, and a blood-rain effect.", fa: "طراحی رابط کاربری خلاقانه و تعاملی با تم وحشت، دارای انیمیشن‌های پیشرفته CSS و افکت باران خون." },
    "willpower-science-amcc": { en: "An interactive, scientific analysis of the neuroscience of willpower \u2014 a dashboard for the anterior midcingulate cortex (aMCC) set against David Goggins\u2019 tough mindset.", fa: "تحلیل تعاملی و علمی نوروساینس اراده؛ داشبورد تعاملی قشر کمربندی میانی قدامی (aMCC) در تقابل با ذهنیت سرسختانه دیوید گاگینز." },
};

function metaFor(name: string) {
  return REPO_META[name.toLowerCase()] ?? {};
}

function mapRepo(r: {
  name: string;
  html_url: string;
  description: string | null;
  language: string | null;
  stargazers_count: number;
  forks_count: number;
  fork: boolean;
  private?: boolean;
  archived: boolean;
  topics?: string[];
  homepage: string | null;
  has_pages?: boolean;
  pushed_at: string;
  updated_at: string;
}): GitHubRepo {
  const meta = metaFor(r.name);
  // GitHub Pages URL: prefer the repo's homepage field; fall back to the
  // canonical <owner>.github.io/<repo> URL when Pages is enabled but the
  // homepage field was left empty (flash-wizard does exactly this).
  const homepage =
    r.homepage ||
    (r.has_pages ? `https://${GITHUB_USER.toLowerCase()}.github.io/${r.name}/` : null);
  return {
    name: r.name,
    url: r.html_url,
    description: r.description ?? meta.en ?? null,
    descriptionFa: meta.fa ?? null,
    language: r.language,
    stars: r.stargazers_count ?? 0,
    forks: r.forks_count ?? 0,
    isFork: Boolean(r.fork),
    isPrivate: Boolean(r.private),
    archived: Boolean(r.archived),
    topics: Array.isArray(r.topics) ? r.topics.slice(0, 6) : [],
    homepage,
    pushedAt: r.pushed_at,
    updatedAt: r.updated_at,
  };
}

async function fetchFromGitHub(): Promise<GitHubRepo[] | null> {
  try {
    const token = process.env.GITHUB_TOKEN;
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "imsoroush-portfolio",
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    // Authenticated call lists owned repos including private ones.
    const endpoint = token
      ? "https://api.github.com/user/repos?visibility=all&affiliation=owner&sort=pushed&per_page=100"
      : `https://api.github.com/users/${GITHUB_USER}/repos?per_page=100&sort=pushed&type=owner`;
    const res = await fetch(endpoint, { headers, cache: "no-store" });
    if (!res.ok) {
      console.error("/api/repos GitHub failed:", res.status);
      return null;
    }
    const list = (await res.json()) as Parameters<typeof mapRepo>[0][];
    if (!Array.isArray(list)) return null;
    return list.map(mapRepo);
  } catch (error) {
    console.error("/api/repos fetch error:", error);
    return null;
  }
}

async function readDbSnapshot(): Promise<ReposPayload | null> {
  try {
    const row = await store.getSnapshot("RepoSnapshot");
    if (!row) return null;
    const repos = JSON.parse(row.payloadJson) as GitHubRepo[];
    if (!Array.isArray(repos) || repos.length === 0) return null;
    return {
      repos,
      source: "db",
      includesPrivate: repos.some((r) => r.isPrivate),
      fetchedAt: new Date(row.updatedAt).getTime(),
    };
  } catch {
    return null;
  }
}

async function writeDbSnapshot(repos: GitHubRepo[]): Promise<void> {
  try {
    await store.putSnapshot("RepoSnapshot", JSON.stringify(repos));
  } catch (error) {
    console.error("/api/repos snapshot write failed:", error);
  }
}

/** Built-in fallback: the full 55-repo account snapshot (public + private). */
const SEED_PAYLOAD: ReposPayload = {
  source: "seed",
  includesPrivate: true,
  fetchedAt: 0,
  repos: [
    {
      name: "ubuntu-optimizer",
      url: "https://github.com/CheginiSoroush/ubuntu-optimizer",
      description: "All-in-one Ubuntu optimization, app-management and repair toolkit — 23 interactive menu tools, 60+ CLI options, honest dry-run previews and one-command undo. Ships laptop/server profiles, a machine-readable JSON system report, and smart tar.gz installs with automatic dependency resolution.",
      descriptionFa: "جعبه‌ابزار همه‌کاره‌ی بهینه‌سازی، مدیریت اپلیکیشن و تعمیر اوبونتو — ۲۳ ابزار منوی تعاملی، بیش از ۶۰ گزینه‌ی CLI، پیش‌نمایش dry-run صادقانه و برگرداندن تغییرات با یک دستور. پروفایل آماده برای لپ‌تاپ و سرور، گزارش سیستمی JSON و نصب هوشمند tar.gz با تشخیص خودکار وابستگی‌ها.",
      language: "Shell",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: false,
      archived: false,
      topics: [],
      homepage: "https://cheginisoroush.github.io/ubuntu-optimizer/",
      pushedAt: "2026-10-12T20:26:58Z",
      updatedAt: "2026-10-12T20:27:02Z",
    },
    {
      name: "projdump",
      url: "https://github.com/CheginiSoroush/projdump",
      description: "Dumps an entire codebase — directory tree, sources and stats — into a single Markdown, XML or JSON file sized to your token budget, ready to paste into Claude, ChatGPT, DeepSeek or Gemini. 100% local, no dependencies beyond bash; the v2 batch scanner is 7–25× faster.",
      descriptionFa: "کل کدبیس — درخت پروژه، سورس‌ها و آمار — را در یک فایل Markdown/XML/JSON هم‌اندازه‌ی بودجه‌ی توکن مدل می‌ریزد تا مستقیم به Claude و ChatGPT و Gemini بدهی. صددرصد لوکال و بدون وابستگی جز Bash؛ اسکنر دسته‌ای نسخه ۲، ۷ تا ۲۵ برابر سریع‌تر است.",
      language: "Shell",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: false,
      archived: false,
      topics: ["bash", "chatgpt", "claude", "cli", "developer-tools", "developer-tools-ai-agent"],
      homepage: "https://cheginisoroush.github.io/projdump/",
      pushedAt: "2026-10-12T20:22:39Z",
      updatedAt: "2026-10-12T20:20:41Z",
    },
    {
      name: "obsidian",
      url: "https://github.com/CheginiSoroush/obsidian",
      description: "Personal Obsidian vault — notes and knowledge base, synced via obsidian-sync-scripts.",
      descriptionFa: "خزانه شخصی Obsidian — یادداشت‌ها و پایگاه دانش؛ با obsidian-sync-scripts همگام می‌شود.",
      language: null,
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-10-12T02:17:59Z",
      updatedAt: "2026-10-12T02:18:07Z",
    },
    {
      name: "obsidian-sync-scripts",
      url: "https://github.com/CheginiSoroush/obsidian-sync-scripts",
      description: "⚡ One Bash script. Three platforms. Battle-hardened Obsidian ↔ GitHub sync — verified backups, atomic repair, self-healing git. Termux · Linux · macOS",
      descriptionFa: "⚡ یک اسکریپت Bash، سه پلتفرم. همگام‌سازی جاافتاده Obsidian با گیت‌هاب — بکاپ تأییدشده، ترمیم اتمیک، گیت خودترمیم. Termux · Linux · macOS",
      language: "Shell",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: false,
      archived: false,
      topics: ["android", "backup", "backup-script", "backup-tool", "bash", "bash-script"],
      homepage: "https://cheginisoroush.github.io/obsidian-sync-scripts/",
      pushedAt: "2026-10-11T07:34:41Z",
      updatedAt: "2026-10-11T07:34:43Z",
    },
    {
      name: "obsidian-project-quest",
      url: "https://github.com/CheginiSoroush/obsidian-project-quest",
      description: "🦉 Turn your projects into a game! A bilingual (EN/FA) Duolingo-style Obsidian vault template — XP, streaks, levels, badges & live dashboards.",
      descriptionFa: "🦉 پروژه‌هات رو بازی کن! قالب دوزبانه (فا/EN) اوبسیدین به سبک دولینگو — XP، استریک، سطح، نشان و داشبورد زنده.",
      language: null,
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: false,
      archived: false,
      topics: ["bilingual", "dataview", "duolingo", "gamification", "obsidian", "obsidian-vault"],
      homepage: "https://cheginisoroush.github.io/obsidian-project-quest/",
      pushedAt: "2026-10-11T07:24:33Z",
      updatedAt: "2026-10-12T12:15:55Z",
    },
    {
      name: "flash-panel",
      url: "https://github.com/CheginiSoroush/flash-panel",
      description: "High-performance serverless proxy panel for Cloudflare Workers — VLESS, Trojan and WARP with a rewritten protocol core (zero-copy parsing, cached auth, anti-stampede KV cache), ETag subscriptions 94% smaller, login rate-limiting and full Telegram-bot control.",
      descriptionFa: "پنل پراکسی پرسرعت و بدون‌سرور برای Cloudflare Workers — VLESS و Trojan و WARP با هسته‌ی کاملاً بازنویسی‌شده (پارس بدون کپی، کش احراز هویت، جلوگیری از stampede)، اشتراک‌های ۹۴٪ کوچک‌تر با ETag، محدودسازی ورود و کنترل کامل با ربات تلگرام.",
      language: "TypeScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: false,
      archived: false,
      topics: [],
      homepage: "https://cheginisoroush.github.io/flash-panel/",
      pushedAt: "2026-09-23T07:28:35Z",
      updatedAt: "2026-10-09T17:59:48Z",
    },
    {
      name: "flash-wizard",
      url: "https://github.com/CheginiSoroush/flash-wizard",
      description: "Browser-based one-click deployment wizard for Flash Panel — creates KV storage, uploads the worker and attaches your custom domain in about 60 seconds. Your API token never leaves the browser; Persian RTL interface built in.",
      descriptionFa: "ویزارد نصب یک‌کلیکی Flash Panel داخل مرورگر — ساخت KV، آپلود ورکر و اتصال دامنه‌ی اختصاصی در حدود ۶۰ ثانیه. توکن API هرگز از مرورگر خارج نمی‌شود و رابط فارسی راست‌چین دارد.",
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: false,
      archived: false,
      topics: [],
      homepage: "https://cheginisoroush.github.io/flash-wizard/",
      pushedAt: "2026-09-23T07:12:34Z",
      updatedAt: "2026-09-23T07:12:37Z",
    },
    {
      name: "willpower-science-amcc",
      url: "https://github.com/CheginiSoroush/willpower-science-amcc",
      description: null,
      descriptionFa: null,
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T10:13:49Z",
      updatedAt: "2026-09-17T17:31:49Z",
    },
    {
      name: "overcoming-laziness-roadmap",
      url: "https://github.com/CheginiSoroush/overcoming-laziness-roadmap",
      description: null,
      descriptionFa: null,
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T10:05:34Z",
      updatedAt: "2026-09-17T17:32:38Z",
    },
    {
      name: "atomic-habits-interactive",
      url: "https://github.com/CheginiSoroush/atomic-habits-interactive",
      description: null,
      descriptionFa: null,
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T10:00:53Z",
      updatedAt: "2026-09-17T17:32:42Z",
    },
    {
      name: "VampSole-WebSite",
      url: "https://github.com/CheginiSoroush/VampSole-WebSite",
      description: null,
      descriptionFa: null,
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T09:11:54Z",
      updatedAt: "2026-09-17T17:33:00Z",
    },
    {
      name: "threejs-solar-system",
      url: "https://github.com/CheginiSoroush/threejs-solar-system",
      description: "Fully interactive simulation built with Three.js, featuring cinematic Bloom & Lensflare effects and NASA textures.",
      descriptionFa: "شبیه‌سازی کاملاً تعاملی با موتور قدرتمند Three.js، افکت‌های سینمایی (Bloom & Lensflare) و تکسچرهای ناسا.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T09:07:20Z",
      updatedAt: "2026-09-17T17:33:07Z",
    },
    {
      name: "style-plus-ecommerce-ui",
      url: "https://github.com/CheginiSoroush/style-plus-ecommerce-ui",
      description: "Advanced, responsive e-commerce UI with features such as stories, a spin-the-wheel game, and a dynamic cart.",
      descriptionFa: "رابط کاربری پیشرفته و واکنش‌گرای فروشگاهی با امکاناتی نظیر استوری، گردونه شانس و سبد خرید پویا.",
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T08:28:56Z",
      updatedAt: "2026-09-17T17:33:16Z",
    },
    {
      name: "StepStyle",
      url: "https://github.com/CheginiSoroush/StepStyle",
      description: null,
      descriptionFa: null,
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T07:54:16Z",
      updatedAt: "2026-09-17T17:33:22Z",
    },
    {
      name: "realistic-earth-webgl",
      url: "https://github.com/CheginiSoroush/realistic-earth-webgl",
      description: "Realistic Earth rendering with Three.js, high-resolution textures, and dynamic lighting.",
      descriptionFa: "رندرینگ واقع‌گرایانه کره زمین با استفاده از Three.js، تکسچرهای با وضوح بالا و نورپردازی دینامیک.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T07:50:21Z",
      updatedAt: "2026-09-17T17:33:26Z",
    },
    {
      name: "portfolio-nebula-theme",
      url: "https://github.com/CheginiSoroush/portfolio-nebula-theme",
      description: "Dark, modern personal template with an interactive Three.js background, typewriter effects, and GSAP animations.",
      descriptionFa: "یک قالب شخصی تاریک و مدرن با پس‌زمینه تعاملی Three.js، افکت‌های تایپ‌رایتر و انیمیشن‌های GSAP.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T07:44:22Z",
      updatedAt: "2026-09-17T17:33:31Z",
    },
    {
      name: "My_Valentine_site",
      url: "https://github.com/CheginiSoroush/My_Valentine_site",
      description: null,
      descriptionFa: null,
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T07:39:14Z",
      updatedAt: "2026-09-17T17:33:36Z",
    },
    {
      name: "microservices-vs-monolith",
      url: "https://github.com/CheginiSoroush/microservices-vs-monolith",
      description: "Interactive visual tool built with Chart.js that recommends the best software architecture based on project needs.",
      descriptionFa: "یک ابزار تعاملی و بصری با Chart.js برای پیشنهاد بهترین معماری نرم‌افزار بر اساس نیازهای پروژه.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T07:35:25Z",
      updatedAt: "2026-09-17T17:33:39Z",
    },
    {
      name: "Luxe",
      url: "https://github.com/CheginiSoroush/Luxe",
      description: null,
      descriptionFa: null,
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T07:14:38Z",
      updatedAt: "2026-09-17T17:33:43Z",
    },
    {
      name: "linux-cheat-sheet",
      url: "https://github.com/CheginiSoroush/linux-cheat-sheet",
      description: "Fast, interactive reference for common CLI commands with live search and quick copy.",
      descriptionFa: "یک مرجع سریع و تعاملی برای دستورات پرکاربرد خط فرمان (CLI) با قابلیت جستجوی زنده و کپی سریع.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T07:03:21Z",
      updatedAt: "2026-09-17T17:33:47Z",
    },
    {
      name: "gitpedia-interactive",
      url: "https://github.com/CheginiSoroush/gitpedia-interactive",
      description: "Interactive encyclopedia of Git commands with a built-in terminal simulator for live command execution and output.",
      descriptionFa: "دانشنامه تعاملی دستورات گیت مجهز به شبیه‌ساز ترمینال داخلی برای اجرای زنده و نمایش خروجی کدها.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-26T06:48:42Z",
      updatedAt: "2026-09-17T17:33:51Z",
    },
    {
      name: "fashionable-3d-experience",
      url: "https://github.com/CheginiSoroush/fashionable-3d-experience",
      description: "Three.js and GSAP combined to build an interactive landing page with depth along the Z-axis.",
      descriptionFa: "ترکیب جادویی Three.js و GSAP برای خلق یک لندینگ‌پیج تعاملی در عمق فضای سه‌بعدی (Z-Axis).",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-25T21:57:25Z",
      updatedAt: "2026-09-17T17:33:55Z",
    },
    {
      name: "fashion-everyday",
      url: "https://github.com/CheginiSoroush/fashion-everyday",
      description: "Modern, minimal design using advanced SVG filter techniques to create dynamic typography effects.",
      descriptionFa: "طراحی مدرن و مینیمال با استفاده از تکنیک‌های پیشرفته فیلترهای SVG برای خلق افکت‌های تایپوگرافی پویا.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-25T19:52:51Z",
      updatedAt: "2026-09-17T17:34:04Z",
    },
    {
      name: "dev-portfolio-3d",
      url: "https://github.com/CheginiSoroush/dev-portfolio-3d",
      description: "Professional personal template with glassmorphism design, a career timeline, and an interactive Three.js background.",
      descriptionFa: "قالب شخصی حرفه‌ای با طراحی شیشه‌ای (Glassmorphism)، تایم‌لاین مسیر شغلی و پس‌زمینه تعاملی Three.js.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-25T19:42:50Z",
      updatedAt: "2026-09-17T17:34:10Z",
    },
    {
      name: "cinematic-solar-system-3d",
      url: "https://github.com/CheginiSoroush/cinematic-solar-system-3d",
      description: "Fully 3D, realistic simulation powered by Three.js, with NASA textures and post-processing effects.",
      descriptionFa: "شبیه‌سازی کاملاً سه‌بعدی و واقع‌گرایانه با موتور قدرتمند Three.js، تکسچرهای ناسا و افکت‌های Post-Processing.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-25T19:37:16Z",
      updatedAt: "2026-09-17T17:34:18Z",
    },
    {
      name: "argus-vpn-landing",
      url: "https://github.com/CheginiSoroush/argus-vpn-landing",
      description: "Modern dark design with GSAP scroll animations, an interactive CSS mockup, and a 3D globe.",
      descriptionFa: "طراحی مدرن و تاریک با انیمیشن‌های اسکرول GSAP، ماک‌آپ تعاملی CSS و کره زمین سه‌بعدی.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-25T19:13:28Z",
      updatedAt: "2026-09-17T17:34:24Z",
    },
    {
      name: "aramia-cbt-app",
      url: "https://github.com/CheginiSoroush/aramia-cbt-app",
      description: "Psychology web app for stress management, featuring LocalStorage persistence, Chart.js charts, and mindfulness tools.",
      descriptionFa: "وب‌اپلیکیشن روان‌شناسی برای مدیریت استرس مجهز به LocalStorage، نمودارهای Chart.js و ابزارهای ذهن‌آگاهی.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-25T11:10:15Z",
      updatedAt: "2026-09-17T17:34:28Z",
    },
    {
      name: "AiFlash-Showcase-Web",
      url: "https://github.com/CheginiSoroush/AiFlash-Showcase-Web",
      description: null,
      descriptionFa: null,
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-25T11:04:56Z",
      updatedAt: "2026-09-17T17:34:33Z",
    },
    {
      name: "3d-cosmic-earth",
      url: "https://github.com/CheginiSoroush/3d-cosmic-earth",
      description: "An Earth sphere generated entirely from math (Simplex Noise) and custom Three.js shaders, with no image textures.",
      descriptionFa: "خلق کره زمین با استفاده از ریاضیات (Simplex Noise) و شیدرنویسی سفارشی در Three.js بدون استفاده از عکس.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-25T11:00:25Z",
      updatedAt: "2026-09-17T17:34:37Z",
    },
    {
      name: "aurora-vpn-landing",
      url: "https://github.com/CheginiSoroush/aurora-vpn-landing",
      description: "Modern glassmorphism design with dynamic background animations and interactive scrolling in vanilla JavaScript.",
      descriptionFa: "طراحی مدرن شیشه‌ای با انیمیشن‌های پس‌زمینه پویا و اسکرول تعاملی با جاوااسکریپت خالص.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-25T10:56:15Z",
      updatedAt: "2026-09-17T17:34:50Z",
    },
    {
      name: "CheginiSoroush",
      url: "https://github.com/CheginiSoroush/CheginiSoroush",
      description: null,
      descriptionFa: null,
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-24T19:23:15Z",
      updatedAt: "2026-08-24T19:25:01Z",
    },
    {
      name: "cloudflare-self-destruct",
      url: "https://github.com/CheginiSoroush/cloudflare-self-destruct",
      description: "Serverless version of the Self-Destruct bot on Cloudflare, using one-minute CRON jobs to destroy messages automatically.",
      descriptionFa: "نسخه Serverless ربات Self-Destruct در کلودفلر، مجهز به CRON Jobs یک دقیقه‌ای برای نابودی خودکار پیام‌ها.",
      language: "Python",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:50:47Z",
      updatedAt: "2026-09-17T17:35:09Z",
    },
    {
      name: "cpp-calculator",
      url: "https://github.com/CheginiSoroush/cpp-calculator",
      description: "A simple but smart C++ CLI calculator — double arithmetic, input validation, divide-by-zero guards and a run-until-quit loop — built as a clean exercise in error handling and control flow.",
      descriptionFa: "ماشین‌حساب ساده اما هوشمند خط فرمان با ++C — اعداد اعشاری، اعتبارسنجی ورودی، جلوگیری از تقسیم بر صفر و حلقه‌ی اجرای مداوم؛ تمرینی تمیز در مدیریت خطا و ساختارهای کنترلی.",
      language: "C++",
      stars: 0,
      forks: 0,
      isFork: false,
      isPrivate: false,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:50:01Z",
      updatedAt: "2026-08-20T18:52:55Z",
    },
    {
      name: "telegram-channel-manager-bot",
      url: "https://github.com/CheginiSoroush/telegram-channel-manager-bot",
      description: "Python bot for channel moderation with RegEx-based automatic text cleanup and a two-step approval system.",
      descriptionFa: "ربات پایتونی برای پایش، پاکسازی خودکار متون با RegEx و سیستم تاییدیه دو مرحله‌ای برای مدیریت کانال.",
      language: "Python",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:49:10Z",
      updatedAt: "2026-09-17T17:35:21Z",
    },
    {
      name: "telegram-temp-file-bot",
      url: "https://github.com/CheginiSoroush/telegram-temp-file-bot",
      description: "Python bot that generates time-limited download links, with forced membership and automatic deletion of files from the user's chat.",
      descriptionFa: "ربات پایتونی برای ایجاد لینک‌های دانلود زمان‌دار، با قابلیت عضویت اجباری و حذف خودکار فایل‌ها از چت کاربر.",
      language: "Python",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:48:48Z",
      updatedAt: "2026-09-17T17:35:30Z",
    },
    {
      name: "Media-Pack-Telegram-Bot",
      url: "https://github.com/CheginiSoroush/Media-Pack-Telegram-Bot",
      description: null,
      descriptionFa: null,
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:17:14Z",
      updatedAt: "2026-09-17T17:35:51Z",
    },
    {
      name: "Ghost-Curator-Telegram-Bot",
      url: "https://github.com/CheginiSoroush/Ghost-Curator-Telegram-Bot",
      description: null,
      descriptionFa: null,
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:16:50Z",
      updatedAt: "2026-08-20T18:17:55Z",
    },
    {
      name: "Audio-Queue-Telegram-Bot",
      url: "https://github.com/CheginiSoroush/Audio-Queue-Telegram-Bot",
      description: null,
      descriptionFa: null,
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:16:26Z",
      updatedAt: "2026-08-20T18:21:04Z",
    },
    {
      name: "configtochannel",
      url: "https://github.com/CheginiSoroush/configtochannel",
      description: "Serverless engine for extracting, managing, and smartly scheduling V2Ray config delivery across multiple Telegram channels.",
      descriptionFa: "موتور Serverless برای استخراج، مدیریت و زمان‌بندی هوشمندِ ارسال کانفیگ‌های V2Ray به چندین کانال تلگرامی.",
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:15:59Z",
      updatedAt: "2026-09-17T17:36:08Z",
    },
    {
      name: "proxy-config-bot",
      url: "https://github.com/CheginiSoroush/proxy-config-bot",
      description: "Network resource distribution system on Cloudflare Workers with a D1 database, forced membership, and automatic updates.",
      descriptionFa: "سیستم توزیع منابع شبکه مبتنی بر Cloudflare Workers، مجهز به دیتابیس D1، عضویت اجباری و آپدیت خودکار.",
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:15:37Z",
      updatedAt: "2026-09-17T17:36:14Z",
    },
    {
      name: "heartadminbot",
      url: "https://github.com/CheginiSoroush/heartadminbot",
      description: "Serverless system for centrally managing dozens of Telegram bots that auto-register reactions in channels, built on Cloudflare D1.",
      descriptionFa: "سیستم Serverless برای مدیریت متمرکز ده‌ها ربات تلگرامی جهت ثبت خودکار ری‌اکشن در کانال‌ها با Cloudflare D1.",
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:15:09Z",
      updatedAt: "2026-09-17T17:36:43Z",
    },
    {
      name: "unsplashphotos",
      url: "https://github.com/CheginiSoroush/unsplashphotos",
      description: "Serverless Telegram bot using CRON jobs to fetch high-quality images from the Unsplash API and publish them on a schedule.",
      descriptionFa: "ربات سرورلس تلگرام مجهز به CRON Jobs برای دریافت تصاویر باکیفیت از Unsplash API و انتشار زمان‌بندی‌شده.",
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:14:44Z",
      updatedAt: "2026-09-17T17:36:47Z",
    },
    {
      name: "KV-Dumper",
      url: "https://github.com/CheginiSoroush/KV-Dumper",
      description: "Serverless Telegram content-queue bot on Cloudflare Workers — queues photos, videos and captioned text in D1, then drip-publishes them with a 10-second delay (background waitUntil) to dodge flood limits, plus an admin panel with queue stats and one-tap purge.",
      descriptionFa: "ربات صف‌بندی محتوای تلگرام روی Cloudflare Workers — عکس، ویدیو و متن با کپشن را در D1 صف می‌کند و با فاصله‌ی ۱۰ ثانیه‌ای در پس‌زمینه منتشر می‌کند تا از محدودیت‌های تلگرام رد نشود؛ به‌همراه پنل مدیریت با آمار صف و پاکسازی فوری.",
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: false,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:13:57Z",
      updatedAt: "2026-09-17T17:36:51Z",
    },
    {
      name: "cloudflare-telegram-bot",
      url: "https://github.com/CheginiSoroush/cloudflare-telegram-bot",
      description: "Telegram bot with a serverless architecture on Cloudflare Workers, backed by a D1 database, KV storage, and rate limiting.",
      descriptionFa: "ربات تلگرامی با معماری بدون سرور روی Cloudflare Workers، مجهز به دیتابیس D1، سیستم KV و Rate Limiting.",
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:13:37Z",
      updatedAt: "2026-09-17T17:36:56Z",
    },
    {
      name: "telegram-bot-boilerplate",
      url: "https://github.com/CheginiSoroush/telegram-bot-boilerplate",
      description: "Standard boilerplate for rapidly building Telegram bots with Python (Asyncio) and structured logging.",
      descriptionFa: "ساختار اولیه و استاندارد (Boilerplate) برای توسعه سریع ربات‌های تلگرامی با پایتون (Asyncio) و سیستم لاگینگ.",
      language: "Python",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:13:13Z",
      updatedAt: "2026-09-17T17:37:00Z",
    },
    {
      name: "Membership-Button-Builder-Telegram-Bot",
      url: "https://github.com/CheginiSoroush/Membership-Button-Builder-Telegram-Bot",
      description: null,
      descriptionFa: null,
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:10:02Z",
      updatedAt: "2026-09-17T17:37:05Z",
    },
    {
      name: "opencv-image-blender",
      url: "https://github.com/CheginiSoroush/opencv-image-blender",
      description: "Python CLI script for combining and blending two images with transparency control.",
      descriptionFa: "اسکریپت خط فرمان (CLI) پایتون برای ترکیب و ادغام (Blending) دو تصویر با کنترل شفافیت.",
      language: "Python",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:05:38Z",
      updatedAt: "2026-10-09T18:20:38Z",
    },
    {
      name: "opencv-face-detection",
      url: "https://github.com/CheginiSoroush/opencv-face-detection",
      description: "Command-line Python script for smart face detection in images using the Haar Cascade algorithm.",
      descriptionFa: "اسکریپت پایتون مبتنی بر خط فرمان برای تشخیص هوشمند چهره در تصاویر با استفاده از الگوریتم Haar Cascade.",
      language: "Python",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:04:24Z",
      updatedAt: "2026-10-09T18:20:28Z",
    },
    {
      name: "fix-network",
      url: "https://github.com/CheginiSoroush/fix-network",
      description: "A simple script to fix Linux network issues after VPN disconnects",
      descriptionFa: "اسکریپت ساده برای تعمیر مشکلات شبکه لینوکس بعد از قطع شدن VPN.",
      language: "Shell",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T18:02:05Z",
      updatedAt: "2026-10-09T18:20:07Z",
    },
    {
      name: "smart-fitness-planner",
      url: "https://github.com/CheginiSoroush/smart-fitness-planner",
      description: null,
      descriptionFa: null,
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T14:20:42Z",
      updatedAt: "2026-09-17T17:37:40Z",
    },
    {
      name: "AiFlash",
      url: "https://github.com/CheginiSoroush/AiFlash",
      description: null,
      descriptionFa: null,
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T14:09:37Z",
      updatedAt: "2026-09-17T17:37:45Z",
    },
    {
      name: "Persian-Gemini-Telegram-Bot",
      url: "https://github.com/CheginiSoroush/Persian-Gemini-Telegram-Bot",
      description: null,
      descriptionFa: null,
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-08-20T08:30:09Z",
      updatedAt: "2026-08-20T08:31:39Z",
    },
    {
      name: "gemini-telegram-worker",
      url: "https://github.com/CheginiSoroush/gemini-telegram-worker",
      description: "Google Gemini AI bot deployed on Cloudflare Workers — serverless and free-tier friendly.",
      descriptionFa: "ربات هوش مصنوعی گوگل گِمینی روی Cloudflare Workers — بدون سرور و مناسب پلن رایگان.",
      language: "JavaScript",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-07-30T17:41:09Z",
      updatedAt: "2026-09-17T17:37:56Z",
    },
    {
      name: "android",
      url: "https://github.com/CheginiSoroush/android",
      description: "Android experiments and mobile playground.",
      descriptionFa: "آزمایش‌های اندروید و زمین بازی موبایلی.",
      language: null,
      stars: 0,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-07-30T05:49:10Z",
      updatedAt: "2026-07-30T05:49:24Z",
    },
    {
      name: "soroush-website",
      url: "https://github.com/CheginiSoroush/soroush-website",
      description: "The previous generation of imsoroush.ir — original static personal website.",
      descriptionFa: "نسل قبلی imsoroush.ir — وب‌سایت شخصی استاتیک قدیمی.",
      language: "HTML",
      stars: 1,
      forks: 0,
      isFork: false,
      isPrivate: true,
      archived: false,
      topics: [],
      homepage: null,
      pushedAt: "2026-06-17T11:40:13Z",
      updatedAt: "2026-07-09T08:54:00Z",
    },
  ],
};

async function load(): Promise<ReposPayload> {
  // 1. fresh memory cache
  if (cache.data && Date.now() - cache.data.fetchedAt < MEMORY_TTL_MS) {
    return cache.data;
  }
  // 2. live fetch (dedup concurrent)
  if (!cache.inflight) {
    cache.inflight = (async () => {
      let payload: ReposPayload;
      const live = await fetchFromGitHub();
      if (live && live.length > 0) {
        await writeDbSnapshot(live);
        payload = {
          repos: live,
          source: "live",
          includesPrivate: live.some((r) => r.isPrivate),
          fetchedAt: Date.now(),
        };
      } else {
        payload = (await readDbSnapshot()) ?? SEED_PAYLOAD;
      }
      // Fill curated + auto-discovered *.imsoroush.ir demo URLs for repos
      // whose GitHub homepage field is empty — applies to live, db and seed
      // payloads. Auto-discovered demos come from the RepoDemo table, written
      // by the auto-sync job (Cloudflare Workers custom-domain matching).
      // Enrich every repo with auto-sync meta (latest release, commit
      // activity) and demo-host health for the uptime dot.
      let demos: Record<string, string> = {};
      let metaByRepo = new Map<string, { latestTag: string | null; latestTagAt: string | null; commitActivity: string }>();
      let healthByHost = new Map<string, boolean>();
      try {
        const [demoRows, metaRows, healthRows] = await Promise.all([
          store.listRepoDemos(),
          store.listRepoMeta(),
          store.listDemoHealth(),
        ]);
        demos = Object.fromEntries(demoRows.map((d) => [d.repo, d.url]));
        metaByRepo = new Map(
          metaRows.map((m) => [
            m.repo,
            { latestTag: m.latestTag, latestTagAt: m.latestTagAt, commitActivity: m.commitActivity },
          ])
        );
        healthByHost = new Map(healthRows.map((h) => [h.host, h.ok]));
      } catch (error) {
        console.error("/api/repos auto-sync tables unavailable:", error);
      }

      const hostOf = (url: string): string | null => {
        try {
          return new URL(url).hostname.toLowerCase();
        } catch {
          return null;
        }
      };

      payload = {
        ...payload,
        repos: payload.repos.map((r) => {
          const homepage =
            r.homepage ?? CURATED_DEMOS[r.name.toLowerCase()] ?? demos[r.name.toLowerCase()] ?? null;
          const meta = metaByRepo.get(r.name);
          const host = homepage ? hostOf(homepage) : null;
          let activity: number[] = [];
          if (meta) {
            try {
              activity = JSON.parse(meta.commitActivity) as number[];
            } catch {
              activity = [];
            }
          }
          return {
            ...r,
            homepage,
            latestTag: meta?.latestTag ?? null,
            latestTagAt: meta?.latestTagAt ?? null,
            commitActivity: activity,
            demoOk: host ? (healthByHost.has(host) ? healthByHost.get(host)! : null) : null,
          };
        }),
      };
      cache.data = payload;
      cache.inflight = null;
      return payload;
    })();
  }
  return cache.inflight;
}

export async function GET(request: Request) {
  const url = new URL(request.url);

  // Lightweight aggregate mode — ?meta=1 returns just the headline numbers
  // (used by the hero stat tiles). Reuses the same load() cascade and cache,
  // so it never triggers extra GitHub calls on its own.
  if (url.searchParams.get("meta") === "1") {
    const payload = await load();
    const repos = payload.repos;
    const publicCount = repos.filter((r) => !r.isPrivate).length;
    return NextResponse.json(
      {
        count: repos.length,
        publicCount,
        privateCount: repos.length - publicCount,
        stars: repos.reduce((s, r) => s + r.stars, 0),
        forks: repos.reduce((s, r) => s + r.forks, 0),
        languages: new Set(repos.filter((r) => r.language).map((r) => r.language)).size,
        pages: repos.filter((r) => r.homepage).length,
        source: payload.source,
        fetchedAt: payload.fetchedAt,
      },
      { headers: { "Cache-Control": "public, max-age=300" } }
    );
  }

  const refresh = url.searchParams.get("refresh") === "1";
  if (refresh && cache.data && Date.now() - cache.data.fetchedAt > 60 * 1000) {
    // Public refresh is honored at most once a minute so it cannot be used
    // to hammer the GitHub API / DB snapshot writes in a loop.
    cache.data = null; // bypass fresh memory cache
  }
  const payload = await load();
  return NextResponse.json(payload, {
    headers: { "Cache-Control": "no-store" },
  });
}
