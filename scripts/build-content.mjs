// Пересборка производных файлов контента из news.json:
//   sitemap.xml, rss.xml, robots.txt
// Запуск: npm run build
import fs from "node:fs";
import path from "node:path";

const BASE = "https://www.specrazdel56.ru";
const ROOT = process.cwd();
// SITE_TODAY=2026-11-21 позволяет собрать контент на фиксированную дату (CI, воспроизводимые сборки).
const TODAY = process.env.SITE_TODAY ? new Date(`${process.env.SITE_TODAY}T23:59:59`) : new Date();
TODAY.setHours(23, 59, 59, 999);

const STATIC_PAGES = [
  "", "ai-agents.html", "antiterroristicheskaya-zashchishchennost.html", "audit-mpb.html",
  "audit-pozharnyh-norm.html", "calc-razryvy-sp4.html", "calc-sp486.html", "calc-sp8-sp10.html",
  "chat.html", "news.html", "portfolio.html", "pozharnaya-proverka.html", "privacy.html",
  "raschet-kategoriy-pomeshcheniy.html", "razdel-13-pmgochs.html",
  "razdel-9-pozharnaya-bezopasnost.html", "razdel-tbe-safety.html", "reviews.html",
];

function parseNewsDate(item) {
  const raw = String(item?.published_at_iso || item?.date || "").trim();
  const m = raw.match(/^(\d{2})\.(\d{2})\.(\d{4})/);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), 23, 59, 59);
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function stripHtml(value) {
  return String(value || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const news = JSON.parse(fs.readFileSync(path.join(ROOT, "news.json"), "utf8"));
const published = news
  .filter((item) => {
    const d = parseNewsDate(item);
    return !d || d.getTime() <= TODAY.getTime();
  })
  .sort((a, b) => (parseNewsDate(b) || 0) - (parseNewsDate(a) || 0));

// ---------- sitemap.xml ----------
const todayIso = `${TODAY.getFullYear()}-${String(TODAY.getMonth() + 1).padStart(2, "0")}-${String(TODAY.getDate()).padStart(2, "0")}`;
const urls = STATIC_PAGES.map(
  (p) => `  <url><loc>${BASE}/${p}</loc><lastmod>${todayIso}</lastmod></url>`
);
for (const item of published) {
  const url = String(item.url || "");
  if (!url.startsWith(`${BASE}/`)) continue;
  const d = parseNewsDate(item);
  const dd = d || TODAY;
  const iso = `${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, "0")}-${String(dd.getDate()).padStart(2, "0")}`;
  urls.push(`  <url><loc>${url}</loc><lastmod>${iso}</lastmod></url>`);
}
fs.writeFileSync(
  path.join(ROOT, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`
);

// ---------- rss.xml ----------
const items = published.slice(0, 10).map((item) => {
  const d = parseNewsDate(item) || TODAY;
  const pubDate = d.toUTCString();
  const url = String(item.url || "");
  return [
    "    <item>",
    `      <title>${escapeXml(item.title)}</title>`,
    `      <link>${escapeXml(url)}</link>`,
    `      <guid isPermaLink="true">${escapeXml(url)}</guid>`,
    `      <pubDate>${pubDate}</pubDate>`,
    `      <description>${escapeXml(stripHtml(item.content).slice(0, 400))}</description>`,
    "    </item>",
  ].join("\n");
});
fs.writeFileSync(
  path.join(ROOT, "rss.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>\n` +
    `  <title>Новости проектирования, строительства и технологий</title>\n` +
    `  <link>${BASE}</link>\n` +
    `  <description>Новости проектирования, строительства и технологий</description>\n` +
    `  <language>ru</language>\n${items.join("\n")}\n</channel></rss>\n`
);

// ---------- robots.txt ----------
fs.writeFileSync(
  path.join(ROOT, "robots.txt"),
  `User-agent: *\nAllow: /\n\nSitemap: ${BASE}/sitemap.xml\n`
);

console.log(`build-content: published ${published.length}/${news.length}, sitemap ${urls.length} urls`);
