// petr_widget.js — Живой чат нейропродавца Петра для сайта specrazdel56.ru
(function () {
  if (window.__petrWidgetLoaded) return;
  window.__petrWidgetLoaded = true;

  const API_BASE = "/api/webchat";
  const MAX_BOT_URL = "https://max.ru/id561901317631_4_bot";
  const EMAIL_ADDR = "designer.85@bk.ru";

  function getClientId() {
    let id = "";
    try { id = localStorage.getItem("petr_client_id") || ""; } catch (_) {}
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || ["anon", "anonymous"].includes(id)) {
      id = "web_" + Math.random().toString(36).slice(2, 10) + "_" + Date.now().toString(36);
      try { localStorage.setItem("petr_client_id", id); } catch (_) {}
    }
    return id;
  }

  const clientId = getClientId();
  let currentContext = document.title || "Сайт СпецРазделПД";
  let isOpen = false;
  let isOnline = false;
  let isSending = false;

  const style = document.createElement("style");
  style.textContent = `
    @keyframes petrPulse {
      0% { box-shadow: 0 0 0 0 rgba(46, 204, 113, 0.75); }
      70% { box-shadow: 0 0 0 8px rgba(46, 204, 113, 0); }
      100% { box-shadow: 0 0 0 0 rgba(46, 204, 113, 0); }
    }
    #petr-launcher {
      position: fixed; right: 20px; bottom: 20px; z-index: 9998;
      display: flex; align-items: center; gap: 10px;
      padding: 13px 18px; border-radius: 50px; border: 1.5px solid #ff9900;
      background: linear-gradient(135deg, #1d1d1d 0%, #101010 100%);
      color: #fff; font-family: Inter, sans-serif; font-weight: 700; font-size: 14px;
      cursor: pointer; box-shadow: 0 12px 30px rgba(0,0,0,0.6), 0 0 18px rgba(255,153,0,0.22);
      transition: transform 0.2s ease, box-shadow 0.2s ease;
    }
    #petr-launcher:hover { transform: translateY(-2px); box-shadow: 0 14px 34px rgba(255,153,0,0.35); }
    .petr-dot {
      width: 10px; height: 10px; border-radius: 50%; background: #2ecc71;
      display: inline-block; flex-shrink: 0; animation: petrPulse 2s infinite;
    }
    .petr-dot.offline { background: #888; animation: none; }

    #petr-box {
      position: fixed; right: 20px; bottom: 82px; z-index: 9999;
      width: 375px; max-width: calc(100vw - 24px); height: 520px; max-height: calc(100vh - 110px);
      background: #141414; border: 1.5px solid #2e2e2e; border-radius: 18px;
      box-shadow: 0 22px 60px rgba(0,0,0,0.75); display: none; flex-direction: column;
      overflow: hidden; font-family: Inter, sans-serif; color: #fff;
    }
    #petr-box.open { display: flex; }

    .petr-header {
      padding: 13px 15px; background: #1c1c1c; border-bottom: 1px solid #2b2b2b;
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
    }
    .petr-title-wrap { display: flex; flex-direction: column; gap: 2px; }
    .petr-title { font-size: 14px; font-weight: 800; color: #fff; display: flex; align-items: center; gap: 7px; }
    .petr-sub { font-size: 11px; color: #b5b5b5; }
    .petr-header-actions { display: flex; align-items: center; gap: 8px; }
    .petr-max-btn {
      font-size: 11px; font-weight: 700; padding: 5px 10px; border-radius: 999px;
      background: rgba(255,153,0,0.14); color: #ff9900; border: 1px solid rgba(255,153,0,0.45);
      text-decoration: none; white-space: nowrap;
    }
    .petr-max-btn:hover { background: #ff9900; color: #111; }
    .petr-close {
      background: none; border: none; color: #aaa; font-size: 20px; cursor: pointer; line-height: 1; padding: 2px 6px;
    }
    .petr-close:hover { color: #ff9900; }

    .petr-messages {
      flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 10px;
      background: #101010;
    }
    .petr-msg {
      max-width: 86%; padding: 10px 13px; border-radius: 13px; font-size: 13.5px; line-height: 1.45;
      white-space: pre-wrap; word-wrap: break-word;
    }
    .petr-msg.bot { align-self: flex-start; background: #1f1f1f; border: 1px solid #2d2d2d; color: #f0f0f0; }
    .petr-msg.user { align-self: flex-end; background: #ff9900; color: #111; font-weight: 500; }
    .petr-msg.typing { color: #a0a0a0; font-style: italic; }

    .petr-input-row {
      padding: 10px; background: #181818; border-top: 1px solid #2a2a2a;
      display: flex; gap: 8px; align-items: center;
    }
    .petr-input {
      flex: 1; padding: 11px 13px; border-radius: 10px; border: 1px solid #333;
      background: #0f0f0f; color: #fff; font-size: 13.5px; outline: none;
    }
    .petr-input:focus { border-color: #ff9900; }
    .petr-send {
      padding: 11px 15px; border-radius: 10px; border: none; cursor: pointer;
      background: linear-gradient(135deg, #ff9900, #e08500); color: #111; font-weight: 800; font-size: 14px;
    }
    .petr-send:disabled { opacity: 0.5; cursor: not-allowed; }
  `;
  document.head.appendChild(style);

  const launcher = document.createElement("button");
  launcher.id = "petr-launcher";
  launcher.type = "button";
  launcher.innerHTML = `<span class="petr-dot offline" id="petrLauncherDot"></span><span id="petrLauncherLabel">Чат с Петром</span>`;

  const box = document.createElement("div");
  box.id = "petr-box";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", "Чат с консультантом");
  box.innerHTML = `
    <div class="petr-header">
      <div class="petr-title-wrap">
        <div class="petr-title"><span class="petr-dot offline" id="petrHeaderDot"></span>Пётр • ИИ-помощник</div>
        <div class="petr-sub" id="petrStatusText">Пн–Пт с 9:00 до 20:00</div>
      </div>
      <div class="petr-header-actions">
        <a class="petr-max-btn" href="${MAX_BOT_URL}" target="_blank" rel="noopener">В MAX</a>
        <button class="petr-close" id="petrCloseBtn" type="button" aria-label="Закрыть">&times;</button>
      </div>
    </div>
    <div class="petr-messages" id="petrMessages" role="log" aria-live="polite" aria-label="Сообщения чата"></div>
    <form class="petr-input-row" id="petrForm">
      <input class="petr-input" id="petrInput" type="text" maxlength="1000" placeholder="Напишите сообщение..." autocomplete="off">
      <button class="petr-send" id="petrSendBtn" type="submit" aria-label="Отправить сообщение">→</button>
    </form>
  `;

  document.body.appendChild(launcher);
  document.body.appendChild(box);

  const messagesEl = document.getElementById("petrMessages");
  const formEl = document.getElementById("petrForm");
  const inputEl = document.getElementById("petrInput");
  const sendBtn = document.getElementById("petrSendBtn");
  const statusText = document.getElementById("petrStatusText");
  const launcherDot = document.getElementById("petrLauncherDot");
  const launcherLabel = document.getElementById("petrLauncherLabel");
  const headerDot = document.getElementById("petrHeaderDot");
  let statusTimer = null;

  function addMessage(text, who) {
    const div = document.createElement("div");
    div.className = "petr-msg " + who;
    div.textContent = text;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return div;
  }

  function setOnlineUi(online) {
    isOnline = online;
    launcherDot.classList.toggle("offline", !online);
    headerDot.classList.toggle("offline", !online);
    launcherLabel.textContent = online
      ? "Чат с Петром • Онлайн"
      : "Чат с Петром • Пн–Пт 9:00–20:00";
    statusText.textContent = online
      ? "Онлайн • Пн–Пт с 9:00 до 20:00"
      : "Не в сети • Пн–Пт с 9:00 до 20:00";
  }

  function startStatusPolling() {
    if (statusTimer) return;
    refreshStatus();
    statusTimer = setInterval(refreshStatus, 15000);
  }

  function stopStatusPolling() {
    if (statusTimer) {
      clearInterval(statusTimer);
      statusTimer = null;
    }
  }

  async function refreshStatus() {
    try {
      const r = await fetch(`${API_BASE}?action=status&t=${Date.now()}`);
      const d = await r.json();
      if (d && d.ok) setOnlineUi(Boolean(d.online));
    } catch (_) {
      setOnlineUi(false);
    }
  }

  async function saveOfflineMessage(text) {
    const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    try {
      await fetch(`${API_BASE}?action=lead`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId,
          email: emailMatch ? emailMatch[0] : "",
          message: text,
          context: currentContext,
        }),
      });
    } catch (_) {}
  }

  const PENDING_KEY = "petr_pending_job_v2";

  function pendingRead() {
    try { return JSON.parse(sessionStorage.getItem(PENDING_KEY) || "null"); }
    catch (_) { return null; }
  }
  function pendingWrite(value) {
    try {
      if (value) sessionStorage.setItem(PENDING_KEY, JSON.stringify(value));
      else sessionStorage.removeItem(PENDING_KEY);
    } catch (_) {}
  }

  async function requestJson(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(url, { ...options, cache: "no-store", signal: controller.signal });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        const err = new Error(response.status === 429 ? "rate" : response.status === 503 ? "busy" : "network");
        err.status = response.status;
        throw err;
      }
      return data;
    } finally { clearTimeout(timer); }
  }

  async function waitForReply(pending, typingEl) {
    // Не выдаём ложный отказ через 45 секунд. Ожидаем тот же jobId,
    // переживаем обрывы check и не отправляем клиентский вопрос повторно.
    let networkErrors = 0;
    while (true) {
      await new Promise(resolve => setTimeout(resolve, document.hidden || !isOpen ? 4000 : 1000));
      try {
        const data = await requestJson(`${API_BASE}?action=check&jobId=${encodeURIComponent(pending.jobId)}`);
        networkErrors = 0;
        if (data.status === "done" && data.reply) {
          typingEl.remove();
          addMessage(data.reply, "bot");
          pendingWrite(null);
          return;
        }
        if (data.status === "expired") {
          typingEl.remove();
          addMessage(`Срок хранения запроса истёк. Повторите вопрос или напишите на ${EMAIL_ADDR}.`, "bot");
          pendingWrite(null);
          return;
        }
        // Только готовый ответ целиком. Никакого отображения токенов/модели.
        typingEl.textContent = Date.now() - pending.createdAt > 45000
          ? "Ответ занимает больше времени. Продолжаю ждать — повторять вопрос не нужно."
          : "Пётр готовит ответ...";
      } catch (_) {
        networkErrors += 1;
        typingEl.textContent = `Связь с сайтом временно прервалась. Продолжаю проверять ответ. Для срочной связи: ${EMAIL_ADDR}.`;
        await new Promise(resolve => setTimeout(resolve, Math.min(15000, 2000 * networkErrors)));
      }
    }
  }

  async function sendMessage(text) {
    text = String(text || "").trim();
    if (!text || isSending) return;
    isSending = true;
    sendBtn.disabled = true;
    addMessage(text, "user");
    inputEl.value = "";
    const typingEl = addMessage("Пётр готовит ответ...", "bot typing");
    try {
      const data = await requestJson(`${API_BASE}?action=send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId, message: text, context: currentContext }),
      });
      if (data.status === "offline" || data.online === false) {
        typingEl.remove();
        setOnlineUi(false);
        // API уже сохранил сообщение. Не дублируем его вторым POST lead.
        addMessage(`Сейчас я временно не в сети. Ваше сообщение сохранено как заявка. Для обратной связи оставьте email или телефон. Срочно можно написать на ${EMAIL_ADDR}.`, "bot");
        return;
      }
      if (!data.jobId) throw new Error("network");
      setOnlineUi(true);
      const pending = { jobId: data.jobId, clientId, text, context: currentContext, createdAt: Date.now() };
      pendingWrite(pending);
      await waitForReply(pending, typingEl);
    } catch (error) {
      typingEl.remove();
      addMessage(error.message === "rate"
        ? `Достигнут лимит сообщений. Попробуйте позже или напишите на ${EMAIL_ADDR}.`
        : error.message === "busy"
          ? `Сервис временно недоступен или очередь заполнена. Попробуйте позже; для срочной связи: ${EMAIL_ADDR}.`
          : `Не удалось подтвердить отправку сообщения. Проверьте связь. Можно написать в MAX или на ${EMAIL_ADDR}.`, "bot");
    } finally {
      isSending = false;
      sendBtn.disabled = false;
      if (isOpen) inputEl.focus();
    }
  }

  async function resumePendingJob() {
    const pending = pendingRead();
    if (!pending || pending.clientId !== clientId || !/^job_[A-Za-z0-9_]+$/.test(pending.jobId || "")) return;
    if (isSending) return;
    isSending = true;
    sendBtn.disabled = true;
    if (pending.context) currentContext = pending.context;
    addMessage(pending.text || "Предыдущий вопрос", "user");
    const typingEl = addMessage("Продолжаю ожидание ответа на предыдущий вопрос...", "bot typing");
    try { await waitForReply(pending, typingEl); }
    finally { isSending = false; sendBtn.disabled = false; }
  }

  function openChat(context, prefill) {
    if (context) currentContext = context;
    isOpen = true;
    launcher.setAttribute("aria-expanded", "true");
    box.classList.add("open");
    startStatusPolling();
    if (!messagesEl.children.length) {
      addMessage("Здравствуйте! Я Пётр, ИИ-помощник Дмитрия. Чем могу помочь?", "bot");
    }
    refreshStatus();
    if (prefill) {
      // Кнопка калькулятора в index.html раньше не передавала объём и аварии.
      // Дополняем её сообщение из существующих полей, без изменения главной.
      if (/калькулятор/i.test(context || "") && document.getElementById("chkGOCHS")?.checked) {
        const volume = Number(document.getElementById("calcVolume")?.value);
        const accidents = Number(document.getElementById("calcAccidents")?.value);
        if (Number.isFinite(volume) && volume > 0 && !/м[³3]|куб/i.test(prefill)) {
          prefill += ` Строительный объём: ${volume} м³.`;
        }
        if (Number.isFinite(accidents) && accidents > 0 && !/источник|потенциальн.*авар/i.test(prefill)) {
          prefill += ` ${Math.floor(accidents)} источников аварий.`;
        }
      }
      sendMessage(prefill);
    } else {
      inputEl.focus();
    }
  }

  launcher.addEventListener("click", () => {
    if (isOpen) {
      isOpen = false;
      launcher.setAttribute("aria-expanded", "false");
      box.classList.remove("open");
      stopStatusPolling();
    } else {
      openChat();
    }
  });

  document.getElementById("petrCloseBtn").addEventListener("click", () => {
    isOpen = false;
    launcher.setAttribute("aria-expanded", "false");
    box.classList.remove("open");
    stopStatusPolling();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isOpen) {
      isOpen = false;
      launcher.setAttribute("aria-expanded", "false");
      box.classList.remove("open");
      stopStatusPolling();
    }
  });

  formEl.addEventListener("submit", (e) => {
    e.preventDefault();
    sendMessage(inputEl.value);
  });

  launcher.setAttribute("aria-expanded", "false");
  window.openPetrChat = openChat;
  refreshStatus();
  resumePendingJob();
})();
