import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT } from '../db.mjs';
import { execFileSync } from 'node:child_process';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const BASE = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
const MODEL = process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini';

export async function fetchPhotoBuffer(url) {
  if (!url) throw new Error('Нет фото');
  if (url.startsWith('/')) {
    const filePath = join(ROOT, 'public', url.replace(/^\/+/, ''));
    const buf = await readFile(filePath);
    const mime = url.toLowerCase().endsWith('.png') ? 'image/png'
      : url.toLowerCase().endsWith('.webp') ? 'image/webp'
      : url.toLowerCase().endsWith('.gif') ? 'image/gif' : 'image/jpeg';
    return { buffer: buf, mime };
  }
  if (!/^https?:\/\//i.test(url)) throw new Error('Неподдерживаемый URL фото');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RekordRegistry/1.0)' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const ct = res.headers.get('content-type') || '';
    const mime = ct.startsWith('image/') ? ct.split(';')[0] : 'image/jpeg';
    return { buffer: buf, mime };
  } finally {
    clearTimeout(timer);
  }
}

export async function recognizeColor(buffer, mime) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY не задан. Добавьте ключ в окружение сервера.');
  const base64 = buffer.toString('base64');
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'Определи основной цвет кузова автомобиля на фотографии. Ответь ОДНИМ словом на русском из списка: красный, оранжевый, жёлтый, зелёный, голубой, синий, фиолетовый, розовый, коричневый, белый, серый, чёрный, бежевый, золотистый, серебристый, бирюзовый. Если цвет не различим или не уверен — ответь "неизвестно".' },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } },
        ],
      }],
      max_tokens: 10,
      temperature: 0,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`AI ${res.status}: ${text.slice(0, 200)}`);
  }
  const json = await res.json();
  const content = (json?.choices?.[0]?.message?.content || '').trim().toLowerCase();
  const word = content.split(/\s+/)[0].replace(/[^\p{L}]/gu, '');
  return word || 'неизвестно';
}

export async function recognizeColorByUrl(url) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY не задан. Добавьте ключ в окружение сервера.');
  const BASE = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const MODEL = process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini';
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'Определи основной цвет кузова автомобиля на фотографии. Ответь ОДНИМ словом на русском из списка: красный, оранжевый, жёлтый, зелёный, голубой, синий, фиолетовый, розовый, коричневый, белый, серый, чёрный, бежевый, золотистый, серебристый, бирюзовый. Если цвет не различим или не уверен — ответь "неизвестно".' },
          { type: 'image_url', image_url: { url } },
        ],
      }],
      max_tokens: 10,
      temperature: 0,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`AI ${res.status}: ${text.slice(0, 200)}`);
  }
  const json = await res.json();
  const content = (json?.choices?.[0]?.message?.content || '').trim().toLowerCase();
  const word = content.split(/\s+/)[0].replace(/[^\p{L}]/gu, '');
  return word || 'неизвестно';
}

// --- Локальное распознавание цвета (бесплатно, OpenCV) ---

const SCRIPT = join(ROOT, 'scripts', 'predict-color.py');

function runLocalScript(filePath) {
  try {
    const out = execFileSync('python3', [SCRIPT, filePath], {
      timeout: 30000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const word = (out || '').trim().toLowerCase();
    return word || 'неизвестно';
  } catch (e) {
    return 'неизвестно';
  }
}

export async function recognizeColorLocal(buffer, mime) {
  const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : mime === 'image/gif' ? '.gif' : '.jpg';
  const dir = mkdtempSync(join(tmpdir(), 'rekord-color-'));
  const filePath = join(dir, 'photo' + ext);
  writeFileSync(filePath, buffer);
  try {
    return runLocalScript(filePath);
  } finally {
    try { unlinkSync(filePath); } catch {}
  }
}

export async function recognizeColorByUrlLocal(url) {
  const { buffer, mime } = await fetchPhotoBuffer(url);
  return recognizeColorLocal(buffer, mime);
}
