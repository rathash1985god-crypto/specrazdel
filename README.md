# СпецРаздел ПД — сайт specrazdel56.ru

Статический сайт (экспорт из Tilda, доработан вручную) + две Vercel Serverless-функции.
Фреймворков и сборки нет: HTML/CSS/JS отдаются как есть, `api/*.js` деплоятся как функции Vercel.

## Структура

| Путь | Назначение |
|---|---|
| `index.html` | главная (hero, услуги, калькулятор стоимости, последние новости) |
| `razdel-*.html`, `antiterroristicheskaya-zashchishchennost.html`, `raschet-kategoriy-pomeshcheniy.html` | страницы услуг |
| `calc-sp486.html`, `calc-sp8-sp10.html`, `calc-razryvy-sp4.html` | бесплатные калькуляторы (клиентская логика) |
| `audit-mpb.html` | экспресс-проверка нормативной базы по PDF/DOCX (pdf.js + mammoth) |
| `news.html` + `news.json` + `news/YYYY/MM/DD/*.html` | блог; `news.json` — источник правды |
| `norms_config.json` | база действующих норм для `audit-mpb.html` и калькуляторов |
| `petr_widget.js` | виджет чата с консультантом (подключается на всех страницах) |
| `api/webchat.js` | очередь сообщений чата в Upstash Redis |
| `scripts/build-content.mjs` | генерация `sitemap.xml`, `rss.xml` из `news.json` |
| `scripts/check-domain.mjs` | проверки CI: старый домен, запрет zoom, будущие даты |

## Переменные окружения (Vercel → Project → Settings → Environment Variables)

| Переменная | Где используется | Что это |
|---|---|---|
| `KV_REST_API_URL` или `UPSTASH_REDIS_REST_URL` | `api/webchat.js` | REST-эндпоинт Upstash |
| `KV_REST_API_TOKEN` или `UPSTASH_REDIS_REST_TOKEN` | `api/webchat.js` | токен Upstash |
| `WEBCHAT_SECRET` | `api/webchat.js` | общий секрет для `poll`/`reply`/`ack` (ПК Петра) |

Без `WEBCHAT_SECRET` служебные действия возвращают 401 (fail closed) — это намеренно.

## Локальный запуск

```bash
npm install
npm run dev        # vercel dev — сайт + api-функции
npm run lint       # html-validate
npm run check      # проверки домена/дат/viewport
npm run build      # перегенерировать sitemap.xml и rss.xml
```

`vercel dev` требует `vercel` CLI и авторизации; для правки вёрстки достаточно любого статического сервера
(`python3 -m http.server`) — но `/api/*` в этом случае работать не будет.

## Контентный пайплайн

1. Новая статья: файл в `news/YYYY/MM/DD/<slug>.html` + запись в `news.json`
   (поля `id`, `date` в формате `ДД.ММ.ГГГГ`, `title`, `url`, `content`, `full_content`).
2. `npm run build` пересобирает `sitemap.xml`, `rss.xml` и `robots.txt`.
3. В `sitemap.xml`/`rss.xml` попадают только статьи с датой **не позже сегодняшней**:
   материалы с будущей датой считаются запланированными и не индексируются.

## Чат с консультантом

`petr_widget.js` общается с `/api/webchat`:

| Действие | Метод | Кто |
|---|---|---|
| `status` | GET | посетитель (лимит 60/мин на IP) |
| `send` | POST | посетитель (10/10 мин на clientId, 30/10 мин на IP) |
| `check` | GET | посетитель (по `jobId`) |
| `lead` | POST | посетитель (5/10 мин на IP) |
| `poll`, `reply`, `ack` | GET/POST | только ПК Петра, `Authorization: Bearer <WEBCHAT_SECRET>` |

Очередь устроена так: `poll` забирает до 3 заданий и кладёт копию в `petr:processing`.
Бот обязан вызвать `ack` с `jobId` после обработки; если `ack` не пришёл за 15 минут,
задание автоматически возвращается в очередь. Списки ограничены по длине и по возрасту
(`petr:queue` — 200 элементов / 6 часов, `petr:offline_leads` — 500 элементов / 30 суток).

## Безопасность

- `api/tg-proxy.js` удалён: он был открытым прокси к Telegram Bot API с токеном бота
  (позволял слать сообщения и читать `getUpdates` кому угодно).
- В `api/webchat.js` добавлены rate limit, ограничение длины полей, капы на очереди и
  constant-time сравнение секрета.
- `audit-mpb.html` подключает pdf.js/mammoth с SRI (`integrity`) и ограничивает размер файла 30 МБ.

## Известные долги

- ~9 картинок в `assets/img/` не используются (остались от экспорта Tilda) — можно удалить после проверки.
- CSS/JS по-прежнему инлайнятся в страницы (~104 КБ на все страницы). Вынести в общие
  `assets/site.css` / `assets/site.js` — отдельная задача, требует визуальной проверки.
- `news.json` содержит `full_content` с HTML; `news.html` чистит его через `sanitizeHtml`,
  но при добавлении нового источника проверяйте разметку вручную.
