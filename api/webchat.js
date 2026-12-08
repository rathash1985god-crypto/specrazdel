// api/webchat.js — Vercel Serverless Function для чата Петра (без VPS, VPN и туннелей)
// Автоматически поддерживает переменные Upstash/Vercel:
//   KV_REST_API_URL / UPSTASH_REDIS_REST_URL / STORAGE_REST_API_URL
//   KV_REST_API_TOKEN / UPSTASH_REDIS_REST_TOKEN / STORAGE_REST_API_TOKEN
//   WEBCHAT_SECRET
//
// Публичные действия: status, send, lead, check.
// Служебные (только с Authorization: Bearer WEBCHAT_SECRET): poll, reply, ack.

const REDIS_URL = (
  process.env.KV_REST_API_URL ||
  process.env.UPSTASH_REDIS_REST_URL ||
  process.env.STORAGE_REST_API_URL ||
  ""
).replace(/\/+$/, "");

const REDIS_TOKEN =
  process.env.KV_REST_API_TOKEN ||
  process.env.UPSTASH_REDIS_REST_TOKEN ||
  process.env.STORAGE_REST_API_TOKEN ||
  "";

const SECRET = process.env.WEBCHAT_SECRET || "";

const ALLOWED_ORIGINS = [
  "https://www.specrazdel56.ru",
  "https://specrazdel56.ru",
  "http://localhost:3000",
];

// Лимиты: защита от спама и от разгона стоимости Upstash.
const LIMITS = {
  statusPerMinute: 60, // виджет опрашивает статус раз в 15 с только при открытом чате
  sendPerClient: 10, // сообщений за окно
  sendPerIp: 30,
  leadPerIp: 5,
  windowSec: 600,
};

const CAPS = {
  queue: 200,
  processing: 200,
  offlineLeads: 500,
};

const MAX_AGE_MS = {
  queue: 6 * 60 * 60 * 1000, // 6 часов: дальше задание уже никому не нужно
  processing: 15 * 60 * 1000, // 15 минут без ack — возвращаем в очередь
  offlineLeads: 30 * 24 * 60 * 60 * 1000, // 30 суток хранения ПДн
};

async function redisCmd(commandArgs) {
  if (!REDIS_URL || !REDIS_TOKEN) {
    throw new Error("Upstash Redis env vars are missing");
  }
  const resp = await fetch(REDIS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${REDIS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(commandArgs),
  });
  const data = await resp.json();
  if (!resp.ok || data.error) {
    throw new Error(data.error || `Redis HTTP ${resp.status}`);
  }
  return data.result;
}

function setCors(req, res) {
  const origin = req.headers.origin || "";
  res.setHeader("Vary", "Origin");
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

// Сравнение без утечки по времени (без импорта node:crypto, чтобы не менять тип модуля).
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isAuthorizedBot(req) {
  if (!SECRET) return false;
  const auth = req.headers.authorization || "";
  return safeEqual(auth, `Bearer ${SECRET}`);
}

function clientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || (req.socket && req.socket.remoteAddress) || "unknown";
}

async function rateLimit(key, limit, windowSec = LIMITS.windowSec) {
  const id = `petr:rl:${key}`;
  const count = Number(await redisCmd(["INCR", id]));
  if (count === 1) await redisCmd(["EXPIRE", id, windowSec]);
  return count <= limit;
}

async function pushCapped(list, value, max) {
  await redisCmd(["RPUSH", list, value]);
  await redisCmd(["LTRIM", list, -max, -1]);
}

function parseBody(req) {
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body || "{}");
    } catch (_) {
      return {};
    }
  }
  return req.body || {};
}

function cleanJob(raw) {
  try {
    const job = JSON.parse(raw);
    if (!job || !job.jobId || !job.message) return null;
    return job;
  } catch (_) {
    return null;
  }
}

async function isPetrOnline() {
  const lastSeen = await redisCmd(["GET", "petr:last_seen"]);
  if (!lastSeen) return false;
  return Date.now() - Number(lastSeen) < 25000; // 25 сек (под опрос раз в 10 сек)
}

// Возвращаем в очередь задания, которые ПК забрал, но не подтвердил (упал, перезагрузка).
async function requeueStaleProcessing() {
  const items = await redisCmd(["LRANGE", "petr:processing", 0, -1]);
  for (const raw of items) {
    let job = null;
    try {
      job = JSON.parse(raw);
    } catch (_) {
      job = null;
    }
    if (!job) {
      await redisCmd(["LREM", "petr:processing", 0, raw]);
      continue;
    }
    const polledAt = Number(job._polledAt || 0);
    if (Date.now() - polledAt > MAX_AGE_MS.processing) {
      await redisCmd(["LREM", "petr:processing", 0, raw]);
      const { _polledAt, ...rest } = job;
      await pushCapped("petr:queue", JSON.stringify(rest), CAPS.queue);
    }
  }
}

async function dropStale(list, maxAgeMs) {
  const items = await redisCmd(["LRANGE", list, 0, -1]);
  for (const raw of items) {
    let ts = 0;
    try {
      ts = Number(JSON.parse(raw).ts || 0);
    } catch (_) {
      ts = 0;
    }
    if (!ts || Date.now() - ts > maxAgeMs) {
      await redisCmd(["LREM", list, 0, raw]);
    }
  }
}

export default async function handler(req, res) {
  setCors(req, res);
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const action = String(req.query.action || "").trim();
  const ip = clientIp(req);

  try {
    // 1. Проверка статуса Петра (онлайн ли ПК)
    if (req.method === "GET" && action === "status") {
      if (!(await rateLimit(`status:${ip}`, LIMITS.statusPerMinute, 60))) {
        return res.status(429).json({ ok: false, error: "Too many requests" });
      }
      const online = await isPetrOnline();
      return res.status(200).json({ ok: true, online });
    }

    // 2. Посетитель отправляет сообщение в очередь
    if (req.method === "POST" && action === "send") {
      const body = parseBody(req);
      const message = String(body.message || "").trim().slice(0, 1200);
      const clientId = String(body.clientId || "anon").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "anon";
      const context = String(body.context || "Сайт specrazdel56.ru").replace(/[\u0000-\u001f]/g, " ").slice(0, 100);

      if (!message) {
        return res.status(400).json({ ok: false, error: "Empty message" });
      }
      if (!(await rateLimit(`send:client:${clientId}`, LIMITS.sendPerClient))) {
        return res.status(429).json({ ok: false, error: "Too many messages" });
      }
      if (!(await rateLimit(`send:ip:${ip}`, LIMITS.sendPerIp))) {
        return res.status(429).json({ ok: false, error: "Too many messages" });
      }

      const online = await isPetrOnline();
      if (!online) {
        // Сообщение не теряем: сохраняем как офлайн-лид с тем же TTL-контролем.
        await pushCapped(
          "petr:offline_leads",
          JSON.stringify({ clientId, email: "", message, context, ts: Date.now() }),
          CAPS.offlineLeads
        );
        return res.status(200).json({ ok: true, online: false, status: "offline" });
      }

      const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const job = { jobId, clientId, message, context, ts: Date.now() };

      await redisCmd(["SET", `petr:res:${jobId}`, JSON.stringify({ status: "pending" }), "EX", 180]);
      await pushCapped("petr:queue", JSON.stringify(job), CAPS.queue);

      return res.status(200).json({ ok: true, online: true, jobId });
    }

    // 3. Посетитель проверяет, пришёл ли ответ Петра
    if (req.method === "GET" && action === "check") {
      const jobId = String(req.query.jobId || "").trim();
      if (!/^job_[A-Za-z0-9_]+$/.test(jobId)) {
        return res.status(400).json({ ok: false, error: "Missing jobId" });
      }
      const raw = await redisCmd(["GET", `petr:res:${jobId}`]);
      if (!raw) {
        return res.status(200).json({ ok: true, status: "expired" });
      }
      let parsed = {};
      try {
        parsed = JSON.parse(raw);
      } catch (_) {
        parsed = {};
      }
      return res.status(200).json({ ok: true, ...parsed });
    }

    // 4. Офлайн-заявка на КП (когда ПК выключен — сохранится и попадёт в pipeline.db при включении)
    if (req.method === "POST" && action === "lead") {
      const body = parseBody(req);
      const email = String(body.email || "").trim().slice(0, 120);
      const message = String(body.message || "").trim().slice(0, 1000);
      const clientId = String(body.clientId || "offline").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "offline";
      const context = String(body.context || "Запрос КП (офлайн)").replace(/[\u0000-\u001f]/g, " ").slice(0, 100);

      if (!email && !message) {
        return res.status(400).json({ ok: false, error: "Empty lead" });
      }
      if (!(await rateLimit(`lead:ip:${ip}`, LIMITS.leadPerIp))) {
        return res.status(429).json({ ok: false, error: "Too many requests" });
      }

      await pushCapped(
        "petr:offline_leads",
        JSON.stringify({ clientId, email, message, context, ts: Date.now() }),
        CAPS.offlineLeads
      );
      return res.status(200).json({ ok: true });
    }

    // 5. ПК Петра (petr_bot.py) забирает очередь и обновляет heartbeat
    if (req.method === "GET" && action === "poll") {
      if (!isAuthorizedBot(req)) {
        return res.status(401).json({ ok: false, error: "Unauthorized" });
      }
      await redisCmd(["SET", "petr:last_seen", String(Date.now()), "EX", 60]);
      await requeueStaleProcessing();
      await dropStale("petr:queue", MAX_AGE_MS.queue);
      await dropStale("petr:offline_leads", MAX_AGE_MS.offlineLeads);

      const jobs = [];
      for (let i = 0; i < 3; i += 1) {
        const raw = await redisCmd(["LPOP", "petr:queue"]);
        if (!raw) break;
        const job = cleanJob(raw);
        if (!job) continue;
        // Дублируем в processing: если бот не пришлёт ack, задание вернётся в очередь.
        await pushCapped("petr:processing", JSON.stringify({ ...job, _polledAt: Date.now() }), CAPS.processing);
        jobs.push(job);
      }

      const offlineLeads = [];
      for (let i = 0; i < 10; i += 1) {
        const raw = await redisCmd(["LPOP", "petr:offline_leads"]);
        if (!raw) break;
        try {
          offlineLeads.push(JSON.parse(raw));
        } catch (_) {
          /* битый элемент пропускаем */
        }
      }

      return res.status(200).json({ ok: true, jobs, offline_leads: offlineLeads });
    }

    // 6. ПК Петра (petr_bot.py) подтверждает обработку задания
    if (req.method === "POST" && action === "ack") {
      if (!isAuthorizedBot(req)) {
        return res.status(401).json({ ok: false, error: "Unauthorized" });
      }
      const body = parseBody(req);
      const jobId = String(body.jobId || "").trim();
      if (!jobId) {
        return res.status(400).json({ ok: false, error: "Missing jobId" });
      }
      const items = await redisCmd(["LRANGE", "petr:processing", 0, -1]);
      for (const raw of items) {
        let parsed = null;
        try {
          parsed = JSON.parse(raw);
        } catch (_) {
          parsed = null;
        }
        if (parsed && parsed.jobId === jobId) {
          await redisCmd(["LREM", "petr:processing", 0, raw]);
        }
      }
      return res.status(200).json({ ok: true });
    }

    // 7. ПК Петра (petr_bot.py) возвращает готовый ответ
    if (req.method === "POST" && action === "reply") {
      if (!isAuthorizedBot(req)) {
        return res.status(401).json({ ok: false, error: "Unauthorized" });
      }
      const body = parseBody(req);
      const jobId = String(body.jobId || "").trim();
      const reply = String(body.reply || "").trim().slice(0, 4000);
      if (!jobId || !reply) {
        return res.status(400).json({ ok: false, error: "Missing jobId or reply" });
      }
      const calc = body.calc && typeof body.calc === "object" ? body.calc : null;
      await redisCmd([
        "SET",
        `petr:res:${jobId}`,
        JSON.stringify({ status: "done", reply, calc }),
        "EX",
        180,
      ]);
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ ok: false, error: "Unknown action" });
  } catch (err) {
    console.error("webchat error:", err);
    // Не отдаём внутренние сообщения об ошибках (Redis URL, имена ключей) наружу.
    return res.status(500).json({ ok: false, error: "Internal error" });
  }
}
