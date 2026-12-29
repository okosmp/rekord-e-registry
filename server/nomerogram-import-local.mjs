#!/usr/bin/env node
// ============================================================================
// Импорт результатов локального сбора Nomerogram.ru
// ============================================================================
//
// Использование:
//   node server/nomerogram-import-local.mjs data/nomerogram-local-results.json
//   node server/nomerogram-import-local.mjs data/nomerogram-local-results.json --dry-run
//
// Читает JSON, созданный scripts/nomerogram-local.mjs, и применяет к базе:
//   - фото (addPhoto) — только s.nomerogram.ru/photo/
//   - заметки (notes) с данными из Nomerogram
//   - обновление полей (год, пробег, мощность и т.д.) при наличии
//   - источник 'nomerogram' добавляется в sources при новой информации
//
// ============================================================================

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, all } from './db.mjs';
import { getCar, updateCar, addPhoto, deletePhoto } from './store.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const DRY_RUN = flag('dry-run');

const filePath = args.find((a) => !a.startsWith('--')) || join(ROOT, 'data', 'nomerogram-local-results.json');

// Только реальные фото Nomerogram: s.nomerogram.ru/photo/
function isRealNomerogramPhoto(url) {
  if (!url) return false;
  const clean = String(url).split('?')[0];
  return clean.includes('s.nomerogram.ru/photo/');
}

// Правдоподобное фото (для страниц /e/... — оригиналы могут лежать на других хостах: VK и т.п.)
function isLikelyPhotoUrl(url) {
  if (!url) return false;
  const clean = String(url).split('?')[0];
  if (!/\.(jpe?g|png|webp|gif)$/i.test(clean)) return false;
  if (/logo|icon|avatar|banner|sprite|flag|404|counter|tiktok|youtube|telegram|odnoklassniki|favicon|gstatic|yadro/i.test(clean)) return false;
  if (clean.length < 30) return false;
  return true;
}

async function main() {
  console.log('=== Импорт результатов Nomerogram (локальный сбор) ===');
  console.log('Файл:', filePath);
  console.log('Режим:', DRY_RUN ? 'DRY-RUN (без записи)' : 'ЗАПИСЬ В БД');
  console.log('');

  const raw = await readFile(filePath, 'utf8');
  const data = JSON.parse(raw);
  const entries = data.entries || [];
  console.log(`Записей в файле: ${entries.length}`);
  console.log(`Итоги из файла: найдено ${data.totals?.found || 0}, не найдено ${data.totals?.notFound || 0}`);
  console.log('');

  let imported = 0;
  let skipped = 0;
  let notFound = 0;
  let errors = 0;
  let photosAdded = 0;
  let photosRemoved = 0;
  let fieldsUpdated = 0;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const car = getCar(e.carId);
    if (!car) {
      console.log(`[${i + 1}/${entries.length}] ${e.plate} — карточка не найдена в БД, пропуск`);
      skipped++;
      continue;
    }

    if (e.status !== 'found') {
      console.log(`[${i + 1}/${entries.length}] ${e.plate} — статус "${e.status}", пропуск`);
      notFound++;
      continue;
    }

    console.log(`[${i + 1}/${entries.length}] ${e.plate} (${car.registry_no}) — импорт`);

    try {
      // Страницы отдельных фото /e/...: на каждой берём только главное (большое) фото —
      // первый s.nomerogram.ru/photo/ в списке (так его сохраняет сборщик).
      // Только страницы отдельных фото /e/...: ссылки на /n/... ведут на карточки других машин.
      const photoPageResults = (Array.isArray(e.photoPageData) ? e.photoPageData : [])
        .filter((pp) => pp && typeof pp.url === 'string' && /nomerogram\.ru\/e\//i.test(pp.url));
      const mainPhotoOf = (pp) => {
        if (!pp || pp.dead || !pp.ok) return null;
        const url = (pp.photos || [])
          .map((u) => String(u).split('?')[0])
          .find((u) => isRealNomerogramPhoto(u));
        return url || null;
      };
      const origUrls = new Set(photoPageResults.map(mainPhotoOf).filter(Boolean));

      // 1. Фото со страницы /n/... — только если оригиналы со страниц /e/... не собраны.
      // Иначе это старые миниатюры, их не добавляем.
      const knownUrls = new Set((car.photos || []).map((p) => p.url));
      let added = 0;
      const batchUrls = new Set();
      if (origUrls.size === 0) {
        for (const url of (e.photos || [])) {
          if (!isRealNomerogramPhoto(url)) continue;
          const clean = String(url).split('?')[0];
          if (knownUrls.has(clean) || batchUrls.has(clean)) continue;
          batchUrls.add(clean);
          if (!DRY_RUN) {
            addPhoto(car.id, { url: clean, caption: 'Nomerogram.ru (локальный сбор)' });
          }
          added++;
          photosAdded++;
          knownUrls.add(clean);
        }
        if (added > 0) console.log(`   Фото добавлено: ${added}`);
      }

      // 2. Фото из объявлений — только s.nomerogram.ru/photo/, пропускаем мёртвые страницы
      for (const ad of (e.adData || [])) {
        if (ad.dead) continue;
        for (const url of (ad.photos || [])) {
          if (!isRealNomerogramPhoto(url)) continue;
          const clean = String(url).split('?')[0];
          if (knownUrls.has(clean) || batchUrls.has(clean)) continue;
          batchUrls.add(clean);
          if (!DRY_RUN) {
            addPhoto(car.id, { url: clean, caption: `Nomerogram.ru → ${new URL(ad.url).hostname}` });
          }
          added++;
          photosAdded++;
          knownUrls.add(clean);
        }
      }

      // 2b. Фото-оригиналы со страниц /e/... — по одному главному фото с каждой страницы
      let origAdded = 0;
      for (const url of origUrls) {
        if (knownUrls.has(url) || batchUrls.has(url)) continue;
        batchUrls.add(url);
        if (!DRY_RUN) {
          addPhoto(car.id, { url, caption: 'Nomerogram.ru (оригинал)' });
        }
        added++;
        photosAdded++;
        origAdded++;
        knownUrls.add(url);
      }
      if (origAdded > 0) console.log(`   Фото-оригиналов добавлено: ${origAdded}`);

      // 2c. Замена миниатюр: если со всех страниц /e/... собраны оригиналы,
      // удаляем старые миниатюры этого авто с основной страницы /n/...
      const ePages = (Array.isArray(e.photoPages) ? e.photoPages : [])
        .filter((u) => typeof u === 'string' && /nomerogram\.ru\/e\//i.test(u));
      const ppPlanned = ePages.length > 0 ? ePages.length : photoPageResults.length;
      const ppDone = photoPageResults.filter((pp) => {
        const main = mainPhotoOf(pp);
        return !!main && origUrls.has(main);
      }).length;
      let removedThumbs = 0;
      if (ppPlanned > 0 && ppDone >= ppPlanned) {
        const freshCar = getCar(car.id);
        const oldThumbs = ((freshCar && freshCar.photos) || []).filter((p) =>
          p.caption === 'Nomerogram.ru (локальный сбор)'
          && isRealNomerogramPhoto(p.url)
          && !origUrls.has(String(p.url).split('?')[0]));
        if (oldThumbs.length > 0) {
          if (!DRY_RUN) {
            for (const p of oldThumbs) deletePhoto(p.id);
          }
          removedThumbs = oldThumbs.length;
          photosRemoved += removedThumbs;
          console.log(`   Удалено миниатюр (заменены оригиналами): ${removedThumbs}`);
        }
      } else if (photoPageResults.length > 0) {
        console.log(`   Миниатюры не удалены: собрано страниц /e/ ${ppDone} из ${ppPlanned}`);
      }

      // 3. Обновление полей (только если есть данные и уверенность low)
      const patch = {};
      const fields = e.fields || {};
      let hasNewInfo = false;
      // Год — только если отличается и confidence low
      if (fields.year && fields.year !== car.year && car.year_confidence === 'low') {
        const y = Number(fields.year);
        if (y >= 1970 && y <= 1995) {
          patch.year = y;
          patch.year_confidence = 'high';
          patch.notes = (car.notes || '') + `\n⚠ Nomerogram.ru: год уточнён ${car.year} → ${y} г.`;
          hasNewInfo = true;
        }
      }
      // Мощность
      if (fields.power && !car.power) {
        patch.power = Number(fields.power);
        hasNewInfo = true;
      }
      // Пробег
      if (fields.mileage && !car.mileage) {
        patch.mileage = Number(fields.mileage);
        hasNewInfo = true;
      }

      // Поля из объявлений (пропускаем мёртвые страницы)
      for (const ad of (e.adData || [])) {
        if (ad.dead) continue;
        const af = ad.fields || {};
        if (af.year && !patch.year && car.year_confidence === 'low') {
          const y = Number(af.year);
          if (y >= 1970 && y <= 1995 && y !== car.year) {
            patch.year = y;
            patch.year_confidence = 'high';
            patch.notes = (car.notes || '') + `\n⚠ Nomerogram.ru: год уточнён ${car.year} → ${y} г. (из объявления)`;
            hasNewInfo = true;
          }
        }
        if (af.power && !car.power && !patch.power) {
          patch.power = Number(af.power);
          hasNewInfo = true;
        }
        if (af.mileage && !car.mileage && !patch.mileage) {
          patch.mileage = Number(af.mileage);
          hasNewInfo = true;
        }
        if (af.price && !car.price) {
          patch.price = Number(af.price);
          hasNewInfo = true;
        }
      }

      // Заметка с ссылками
      const noteLines = [];
      if (e.nomerogramUrl) noteLines.push(`Nomerogram: ${e.nomerogramUrl}`);
      if (e.adLinks && e.adLinks.length > 0) {
        noteLines.push('Объявления:');
        for (const ad of e.adLinks) {
          noteLines.push(`  - ${ad.text.slice(0, 80)}: ${ad.href}`);
        }
      }
      if (noteLines.length > 0) {
        const existingNotes = car.notes || '';
        if (!existingNotes.includes('Nomerogram:')) {
          patch.notes = (patch.notes || existingNotes) + '\n' + noteLines.join('\n');
        }
      }

      // Источник: добавляем 'nomerogram' в sources при новой информации или новых фото
      if (hasNewInfo || added > 0) {
        const currentSources = Array.isArray(car.sources) ? car.sources : (car.source ? [car.source] : []);
        const merged = [...new Set([...currentSources, 'nomerogram'])];
        if (JSON.stringify(merged) !== JSON.stringify(currentSources)) {
          patch.sources = merged;
        }
      }

      if (Object.keys(patch).length > 0) {
        if (!DRY_RUN) {
          updateCar(car.id, patch, { note: 'Импорт Nomerogram (локальный сбор)' });
        }
        fieldsUpdated++;
        console.log(`   Обновлено полей: ${Object.keys(patch).join(', ')}`);
      }

      imported++;
    } catch (err) {
      errors++;
      console.log(`   ОШИБКА: ${err.message}`);
    }
  }

  console.log('');
  console.log('=== ИТОГИ ИМПОРТА ===');
  console.log(`Импортировано:  ${imported}`);
  console.log(`Пропущено:      ${skipped}`);
  console.log(`Не найдено:     ${notFound}`);
  console.log(`Ошибок:         ${errors}`);
  console.log(`Фото добавлено: ${photosAdded}`);
  console.log(`Фото удалено (миниатюры): ${photosRemoved}`);
  console.log(`Карточек обновлено: ${fieldsUpdated}`);
}

main().catch((err) => {
  console.error('КРИТИЧЕСКАЯ ОШИБКА:', err);
  process.exit(1);
});
