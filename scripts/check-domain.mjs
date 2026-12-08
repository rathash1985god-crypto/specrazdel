// Проверки, которые ломают сайт тихо: старый домен, запрет zoom, относительный виджет,
// несуществующий эндпоинт чата, будущие даты в sitemap.
// Запуск: npm run check
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const TODAY = process.env.SITE_TODAY ? new Date(`${process.env.SITE_TODAY}T23:59:59`) : new Date();
TODAY.setHours(23, 59, 59, 999);

const OLD_DOMAIN = "rathash1985god-crypto.github.io";
const EXTENSIONS = new Set([".html", ".xml", ".txt", ".json", ".js", ".mjs", ".md", ".yml"]);
const SKIP_DIRS = new Set(["node_modules", ".git", ".vercel"]);

const errors = [];
const warnings = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name));
      continue;
    }
    if (!EXTENSIONS.has(path.extname(entry.name))) continue;
    const file = path.join(dir, entry.name);
    const rel = path.relative(ROOT, file);
    if (rel === path.join("scripts", "check-domain.mjs")) continue; // в самом скрипте эти строки и должны быть
    const text = fs.readFileSync(file, "utf8");

    if (text.includes(OLD_DOMAIN)) errors.push(`${rel}: найден старый домен ${OLD_DOMAIN}`);
    if (text.includes("user-scalable=no")) errors.push(`${rel}: запрещено масштабирование (user-scalable=no)`);
    if (text.includes("maximum-scale=1")) errors.push(`${rel}: maximum-scale ограничивает zoom`);
    if (text.includes('src="petr_widget.js"')) errors.push(`${rel}: виджет подключён относительным путём`);
    if (text.includes("/api/chat")) errors.push(`${rel}: обращение к несуществующему /api/chat`);
    if (rel === "sitemap.xml") {
      for (const m of text.matchAll(/<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/g)) {
        if (new Date(`${m[1]}T23:59:59`) > TODAY) {
          errors.push(`${rel}: lastmod в будущем — ${m[1]}`);
        }
      }
    }
    if (rel === "news.json") {
      try {
        const items = JSON.parse(text);
        for (const item of items) {
          const d = new Date(String(item.published_at_iso || item.date || ""));
          if (!Number.isNaN(d.getTime()) && d > TODAY) {
            warnings.push(`news.json: запись id=${item.id} датирована будущим (${item.date})`);
          }
        }
      } catch (err) {
        errors.push(`news.json: не парсится — ${err.message}`);
      }
    }
  }
}

walk(ROOT);

for (const w of warnings) console.warn(`WARN  ${w}`);
for (const e of errors) console.error(`ERROR ${e}`);

if (errors.length) {
  console.error(`\ncheck-domain: ${errors.length} ошибок, ${warnings.length} предупреждений`);
  process.exit(1);
}
console.log(`check-domain: OK (${warnings.length} предупреждений)`);
