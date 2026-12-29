import { run, all } from './db.mjs';
import { normalizeRecord } from './importer/normalize.mjs';
import { adapters } from './importer/sources.mjs';
import { applyRecord } from './store.mjs';

const ts = () => new Date().toISOString();

function finishRun(id, report) {
  run(
    `UPDATE sync_runs SET finished_at = ?, sources = ?, added = ?, updated = ?, skipped = ?, errors = ?,
      status = ?, log = ? WHERE id = ?`,
    [
      ts(), report.sources.join(','), report.added, report.updated, report.skipped, report.errors,
      report.status, report.log.join('\n'), id,
    ],
  );
}

/**
 * Основной цикл автообновления: опрос включённых источников → нормализация →
 * дедупликация и слияние в базу.
 */
export async function runSync(options = {}) {
  const { trigger = 'manual', dryRun = false, only = null } = options;
  const startedAt = ts();
  const report = {
    id: null, dryRun, trigger, sources: [], added: 0, updated: 0, skipped: 0, errors: 0,
    status: 'done', log: [], preview: [],
  };

  const info = run(
    `INSERT INTO sync_runs (started_at, trigger, status) VALUES (?, ?, 'running')`,
    [startedAt, trigger],
  );
  report.id = Number(info.lastInsertRowid);
  report.log.push(`[${startedAt}] запуск синхронизации (${trigger})${dryRun ? ' — проверка без записи' : ''}`);

  const list = adapters().filter((a) => (only ? only.includes(a.key) : a.enabled));
  if (!list.length) {
    report.log.push('Нет включённых источников. Подключите фид/прокси или положите файл в data/inbox.');
  }

  // Каждый источник запускается независимо: таймаут 90 секунд на адаптер,
  // ошибка одного не блокирует остальные.
  for (const adapter of list) {
    report.sources.push(adapter.key);
    report.log.push(`→ ${adapter.label}: запрос…`);
    let payload;
    try {
      payload = await Promise.race([
        adapter.run(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("таймаут 300 сек")), 300000)),
      ]);
    } catch (err) {
      report.errors += 1;
      report.log.push(`  ✕ ${adapter.label}: ошибка — ${err.message}`);
      continue;
    }
    const items = payload?.items ?? [];
    report.log.push(`  получено записей: ${items.length}${payload?.detail ? ` (${payload.detail})` : ''}`);

    for (const item of items) {
      const { record, errors } = normalizeRecord(item, { source: item.source || adapter.key });
      if (errors.length) {
        report.skipped += 1;
        report.errors += 1;
        report.log.push(`  ! пропуск: ${errors.join('; ')}`);
        continue;
      }
      let result;
      try {
        result = applyRecord(record, { dryRun, note: `Синхронизация: ${adapter.label}` });
      } catch (err) {
        report.errors += 1;
        report.log.push(`  ✕ ошибка записи: ${err.message}`);
        continue;
      }
      if (result.action === 'created') {
        report.added += 1;
        report.log.push(`  + новая: ${record.year} ${record.body} ${record.engine_label || ''} — ${record.registryNo || result.registryNo}`);
      } else if (result.action === 'updated') {
        report.updated += 1;
        report.log.push(`  ~ обновлена ${result.registryNo}: ${result.changes.join(', ')}`);
      } else {
        report.skipped += 1;
      }
      if (dryRun && (result.action === 'created' || result.action === 'updated')) {
        report.preview.push({ ...result, year: record.year, body: record.body, color: record.color_name });
      }
    }

    if (!dryRun && payload?.consumed && adapter.after) {
      await adapter.after(payload.consumed).catch(() => {});
      report.log.push(`  файлы перенесены в processed/`);
    }
  }

  report.log.push(
    `итог: +${report.added} новых, ~${report.updated} обновлено, ${report.skipped} без изменений, ошибок ${report.errors}`,
  );
  if (!dryRun) finishRun(report.id, report);
  else run('DELETE FROM sync_runs WHERE id = ?', [report.id]);
  return report;
}

export function listRuns(limit = 20) {
  return all('SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?', [Number(limit) || 20]).map((r) => ({
    ...r,
    log: r.log ? String(r.log).split('\n') : [],
  }));
}
