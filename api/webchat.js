// api/webchat.js — Vercel + Upstash, совместимый контракт send/check/poll/reply.
// Локальная модель остаётся на ПК. WEBCHAT_SECRET хранится только на сервере и ПК.
import { randomBytes, timingSafeEqual } from "node:crypto";

const REDIS_URL = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || process.env.STORAGE_REST_API_URL || "").replace(/\/+$/, "");
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || process.env.STORAGE_REST_API_TOKEN || "";
const SECRET = process.env.WEBCHAT_SECRET || "";
function setting(name, fallback, min, max) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}
const HEARTBEAT_MS = setting("WEBCHAT_ONLINE_SECONDS", 60, 20, 300) * 1000;
const LEASE_MS = setting("WEBCHAT_LEASE_SECONDS", 180, 60, 900) * 1000;
const RESULT_TTL = setting("WEBCHAT_RESULT_TTL_SECONDS", 3600, 300, 86400);
const QUEUE_AGE = 6 * 60 * 60 * 1000;
const LEAD_AGE = 30 * 24 * 60 * 60 * 1000;
const PENDING_TTL = Math.max(RESULT_TTL, Math.ceil(QUEUE_AGE / 1000));
const ORIGINS = new Set(["https://www.specrazdel56.ru", "https://specrazdel56.ru", "http://localhost:3000"]);

async function redisCmd(args) {
  if (!REDIS_URL || !REDIS_TOKEN) throw new Error("Missing Redis configuration");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(REDIS_URL, {
      method: "POST", signal: controller.signal,
      headers: { Authorization: `Bearer ${REDIS_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    const data = await response.json();
    if (!response.ok || data.error) throw new Error(data.error || `Redis HTTP ${response.status}`);
    return data.result;
  } finally { clearTimeout(timer); }
}

// Важные переходы очереди выполняются атомарно за один HTTP round-trip к Redis.
const COMMON_LUA = `
local function decode(raw)
  if not raw then return nil end
  local ok, item = pcall(cjson.decode, raw)
  if ok and type(item) == 'table' then return item end
  return nil
end
local function allowed(key, limit, seconds)
  local count = redis.call('INCR', key)
  if count == 1 then redis.call('EXPIRE', key, seconds) end
  return count <= limit
end
local function removeJob(list, jobId)
  local items = redis.call('LRANGE', list, 0, -1)
  for _, raw in ipairs(items) do
    local job = decode(raw)
    if not job or job.jobId == jobId then redis.call('LREM', list, 0, raw) end
  end
end
`;
async function lua(script, args = []) {
  return redisCmd(["EVAL", COMMON_LUA + script, 0, ...args]);
}

const STATUS_LUA = `
if not allowed('petr:rl:status:' .. ARGV[1], 60, 60) then return -1 end
local seen = tonumber(redis.call('GET', 'petr:last_seen') or '0')
if tonumber(ARGV[2]) - seen < tonumber(ARGV[3]) then return 1 end
return 0
`;
const SEND_LUA = `
local now = tonumber(ARGV[1])
local job = decode(ARGV[2])
if not allowed('petr:rl:send:client:' .. job.clientId, 10, 600) then return 'rate' end
if not allowed('petr:rl:send:ip:' .. ARGV[3], 30, 600) then return 'rate' end
local seen = tonumber(redis.call('GET', 'petr:last_seen') or '0')
if now - seen >= tonumber(ARGV[4]) then
  redis.call('RPUSH', 'petr:offline_leads', ARGV[2])
  redis.call('LTRIM', 'petr:offline_leads', -500, -1)
  return 'offline'
end
-- Не выбрасываем старые запросы клиентов при заполнении очереди.
if redis.call('LLEN', 'petr:queue') + redis.call('LLEN', 'petr:processing') >= 200 then return 'busy' end
redis.call('SET', 'petr:res:' .. job.jobId, cjson.encode({status='pending', createdAt=now}), 'EX', ARGV[5])
redis.call('RPUSH', 'petr:queue', ARGV[2])
return 'queued'
`;
const POLL_LUA = `
local now = tonumber(ARGV[1])
redis.call('SET', 'petr:last_seen', ARGV[1], 'EX', ARGV[7])
-- Убираем завершённые legacy-задания; незавершённые возвращаем после истечения lease.
local processing = redis.call('LRANGE', 'petr:processing', 0, -1)
for _, raw in ipairs(processing) do
  local job = decode(raw)
  if not job or not job.jobId then
    redis.call('LREM', 'petr:processing', 0, raw)
  else
    local result = decode(redis.call('GET', 'petr:res:' .. job.jobId))
    if result and result.status == 'done' then
      redis.call('LREM', 'petr:processing', 0, raw)
    elseif now - tonumber(job._polledAt or 0) > tonumber(ARGV[2]) then
      redis.call('LREM', 'petr:processing', 0, raw)
      job._polledAt = nil
      redis.call('RPUSH', 'petr:queue', cjson.encode(job))
    end
  end
end
local function expireItems(list, age)
  for _, raw in ipairs(redis.call('LRANGE', list, 0, -1)) do
    local job = decode(raw)
    if not job or now - tonumber(job.ts or 0) > age then
      redis.call('LREM', list, 0, raw)
      if job and job.jobId then
        local previous = decode(redis.call('GET', 'petr:res:' .. job.jobId))
        if not previous or previous.status ~= 'done' then
          redis.call('SET', 'petr:res:' .. job.jobId, cjson.encode({status='expired'}), 'EX', 3600)
        end
      end
    end
  end
end
expireItems('petr:queue', tonumber(ARGV[3]))
expireItems('petr:offline_leads', tonumber(ARGV[4]))
local jobs = {}
for i = 1, tonumber(ARGV[5]) do
  local raw = redis.call('LPOP', 'petr:queue')
  if not raw then break end
  local job = decode(raw)
  if job and job.jobId and job.clientId and job.message then
    local result = decode(redis.call('GET', 'petr:res:' .. job.jobId))
    if not result or result.status ~= 'done' then
      local leased = decode(raw)
      leased._polledAt = now
      redis.call('RPUSH', 'petr:processing', cjson.encode(leased))
      table.insert(jobs, cjson.encode(job))
    end
  end
end
local leads = {}
for i = 1, 10 do
  local raw = redis.call('LPOP', 'petr:offline_leads')
  if not raw then break end
  if decode(raw) then table.insert(leads, raw) end
end
return {jobs, leads}
`;
const REPLY_LUA = `
local key = 'petr:res:' .. ARGV[1]
local previous = decode(redis.call('GET', key))
local accepted = 1
-- Повтор POST после потери HTTP-подтверждения не меняет первый готовый ответ.
if previous and previous.status == 'done' then
  accepted = 0
else
  redis.call('SET', key, ARGV[2], 'EX', ARGV[3])
end
-- Сохранение результата И подтверждение processing — одна атомарная операция.
removeJob('petr:processing', ARGV[1])
removeJob('petr:queue', ARGV[1])
return accepted
`;

function authorized(req) {
  const got = Buffer.from(String(req.headers.authorization || ""));
  const want = Buffer.from(`Bearer ${SECRET}`);
  return Boolean(SECRET) && got.length === want.length && timingSafeEqual(got, want);
}
function bodyOf(req) {
  if (typeof req.body === "string") { try { return JSON.parse(req.body); } catch { return {}; } }
  return req.body && typeof req.body === "object" ? req.body : {};
}
function clientIdOf(value) {
  const id = String(value || "");
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) && !["anon", "anonymous", "offline"].includes(id) ? id : "";
}
function validJobId(value) { return /^job_[A-Za-z0-9_]{1,120}$/.test(value); }

export default async function handler(req, res) {
  const origin = req.headers.origin || "";
  res.setHeader("Vary", "Origin");
  if (ORIGINS.has(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.status(200).end();
  const action = String(req.query.action || "");
  const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
  const fail = (code, error) => res.status(code).json({ ok: false, error });
  try {
    if (["poll", "reply", "ack", "progress"].includes(action) && !authorized(req)) return fail(401, "Unauthorized");
    if (req.method === "GET" && action === "status") {
      const online = Number(await lua(STATUS_LUA, [ip, Date.now(), HEARTBEAT_MS]));
      if (online === -1) return fail(429, "Too many requests");
      return res.status(200).json({ ok: true, online: online === 1 });
    }
    if (req.method === "POST" && action === "send") {
      const body = bodyOf(req);
      const clientId = clientIdOf(body.clientId);
      const message = String(body.message || "").trim().slice(0, 1200);
      const context = String(body.context || "Сайт specrazdel56.ru").replace(/[\u0000-\u001f]/g, " ").slice(0, 100);
      if (!clientId) return fail(400, "A unique clientId is required");
      if (!message) return fail(400, "Empty message");
      const jobId = `job_${Date.now()}_${randomBytes(12).toString("hex")}`;
      const job = { jobId, clientId, message, context, ts: Date.now() };
      const state = await lua(SEND_LUA, [Date.now(), JSON.stringify(job), ip, HEARTBEAT_MS, PENDING_TTL]);
      if (state === "rate") return fail(429, "Too many messages");
      if (state === "busy") return fail(503, "Chat queue is busy; please try again shortly");
      if (state === "offline") return res.status(200).json({ ok: true, online: false, status: "offline" });
      return res.status(200).json({ ok: true, online: true, jobId, pollAfterMs: 1000 });
    }
    if (req.method === "GET" && action === "check") {
      const jobId = String(req.query.jobId || "");
      if (!validJobId(jobId)) return fail(400, "Invalid jobId");
      const raw = await redisCmd(["GET", `petr:res:${jobId}`]);
      const result = raw ? JSON.parse(raw) : { status: "expired" };
      return res.status(200).json({ ok: true, ...result });
    }
    if (req.method === "POST" && action === "lead") {
      const body = bodyOf(req);
      const email = String(body.email || "").trim().slice(0, 120);
      const message = String(body.message || "").trim().slice(0, 1000);
      const clientId = clientIdOf(body.clientId) || `offline_${randomBytes(12).toString("hex")}`;
      const context = String(body.context || "Запрос КП (офлайн)").replace(/[\u0000-\u001f]/g, " ").slice(0, 100);
      if (!email && !message) return fail(400, "Empty lead");
      const result = await lua(`
if not allowed('petr:rl:lead:ip:' .. ARGV[1], 5, 600) then return 0 end
redis.call('RPUSH', 'petr:offline_leads', ARGV[2])
redis.call('LTRIM', 'petr:offline_leads', -500, -1)
return 1`, [ip, JSON.stringify({ clientId, email, message, context, ts: Date.now() })]);
      if (!Number(result)) return fail(429, "Too many requests");
      return res.status(200).json({ ok: true });
    }
    if (req.method === "GET" && action === "poll") {
      const number = Number(req.query.limit ?? 3);
      const limit = Number.isFinite(number) ? Math.min(10, Math.max(0, Math.floor(number))) : 3;
      const [jobs, leads] = await lua(POLL_LUA, [Date.now(), LEASE_MS, QUEUE_AGE, LEAD_AGE, limit, RESULT_TTL, Math.ceil(HEARTBEAT_MS / 1000) + 60]);
      return res.status(200).json({ ok: true, jobs: (jobs || []).map(JSON.parse), offline_leads: (leads || []).map(JSON.parse) });
    }
    if (req.method === "POST" && action === "ack") {
      const jobId = String(bodyOf(req).jobId || "");
      if (!validJobId(jobId)) return fail(400, "Invalid jobId");
      await lua("removeJob('petr:processing', ARGV[1]); return 1", [jobId]);
      return res.status(200).json({ ok: true });
    }
    if (req.method === "POST" && action === "progress") {
      const body = bodyOf(req);
      const jobId = String(body.jobId || "");
      const reply = String(body.reply || "").slice(0, 4000);
      if (!validJobId(jobId) || !reply.trim()) return fail(400, "Invalid progress");
      const accepted = Number(await lua(`
local previous = decode(redis.call('GET', 'petr:res:' .. ARGV[1]))
if previous and previous.status == 'done' then return 0 end
redis.call('SET', 'petr:res:' .. ARGV[1], ARGV[2], 'EX', ARGV[3])
return 1`, [jobId, JSON.stringify({ status: "streaming", reply }), RESULT_TTL]));
      return res.status(200).json({ ok: true, accepted: accepted === 1 });
    }
    if (req.method === "POST" && action === "reply") {
      const body = bodyOf(req);
      const jobId = String(body.jobId || "");
      const reply = String(body.reply || "").trim().slice(0, 4000);
      if (!validJobId(jobId) || !reply) return fail(400, "Invalid jobId or empty reply");
      const calc = body.calc && typeof body.calc === "object" && !Array.isArray(body.calc) ? body.calc : null;
      const accepted = Number(await lua(REPLY_LUA, [jobId, JSON.stringify({ status: "done", reply, calc }), RESULT_TTL]));
      return res.status(200).json({ ok: true, accepted: accepted === 1 });
    }
    return fail(400, "Unknown action");
  } catch (err) {
    console.error("webchat:", err?.message || String(err));
    return fail(503, "Chat temporarily unavailable; please retry");
  }
}

