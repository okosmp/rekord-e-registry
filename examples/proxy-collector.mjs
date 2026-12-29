// Пример прокси-сборщика для внешних площадок (Drom, Avito, Auto.ru, Drive2, Carspotter, Nomerogram).
// Запуск: node examples/proxy-collector.mjs
// Затем задайте REKORD_PROXY_URL=http://127.0.0.1:8790 в .env и запустите синхронизацию.
//
// Этот файл — шаблон: реальный сборщик должен ходить на площадку через ваш прокси/браузер-агент
// (Playwright, Puppeteer, ScrapingBee, BrightData и т. п.) и возвращать записи в формате импорта.
// См. README.md → «Внешние площадки — как извлекать данные».

import http from 'node:http';

const PORT = Number(process.env.PROXY_PORT || 8790);
const QUERY = process.env.REKORD_QUERY || 'Opel Rekord E';

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'POST only' }));
    return;
  }
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    let parsed = {};
    try { parsed = JSON.parse(body || '{}'); } catch {}
    const source = parsed.source || 'unknown';
    const limit = Number(parsed.limit) || 100;
    // TODO: здесь должен быть реальный сборщик для source.
    // Возвращаем пустой список, чтобы конвейер не падал.
    const items = [];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ items, source, query: parsed.query || QUERY, limit }));
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Proxy collector template listening on http://0.0.0.0:${PORT}`);
  console.log(`Set REKORD_PROXY_URL=http://127.0.0.1:${PORT} in your .env`);
});
