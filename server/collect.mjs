import { runSync } from './sync.mjs';
import { collectCommons, collectWikipedia } from './collectors/wikimedia.mjs';
import { archiveData, upsertArchivePhoto, upsertArchiveFact } from './store.mjs';

/**
 * Сбор из открытых источников: RDW (машины), Wikimedia Commons (фото),
 * Wikipedia (справка). RDW идёт через общий конвейер синхронизации, поэтому
 * дедупликация, журнал и dry-run работают так же, как для остальных каналов.
 */
export const COLLECTORS = ['cis', 'commons', 'wikipedia'];

export async function runCollect({ only = COLLECTORS, limit, onProgress } = {}) {
  const startedAt = new Date().toISOString();
  const   report = {
    started_at: startedAt,
    finished_at: null,
    cis: null,
    rdw: null,
    commons: null,
    wikipedia: null,
    log: [],
  };

  if (only.includes('cis')) {
    onProgress?.('СНГ: поиск машин в объявлениях…');
    try {
      report.cis = await runSync({ trigger: 'collector', only: ['kufar', 'opelrekord', 'oldcarfoto', 'drive2', 'autoria'] });
      report.log.push(
        `СНГ: +${report.cis.added} новых, ~${report.cis.updated} обновлено, ошибок ${report.cis.errors}`,
      );
    } catch (err) {
      report.log.push(`СНГ: ошибка — ${err.message}`);
    }
  }


  if (only.includes('commons')) {
    onProgress?.('Commons: поиск свободных фотографий…');
    try {
      const result = await collectCommons({ limit, onProgress });
      for (const photo of result.photos) upsertArchivePhoto(photo);
      report.commons = {
        added: result.photos.length,
        skipped: result.skipped,
        downloaded: result.photos.filter((p) => p.bytes).length,
        detail: result.detail,
      };
      report.log.push(result.detail);
    } catch (err) {
      report.log.push(`Commons: ошибка — ${err.message}`);
    }
  }

  if (only.includes('wikipedia')) {
    onProgress?.('Wikipedia: загрузка справки…');
    try {
      const result = await collectWikipedia();
      for (const fact of result.facts) upsertArchiveFact(fact);
      report.wikipedia = { added: result.facts.length, detail: result.detail };
      report.log.push(result.detail);
    } catch (err) {
      report.log.push(`Wikipedia: ошибка — ${err.message}`);
    }
  }

  report.finished_at = new Date().toISOString();
  report.archive = archiveData().stats;
  return report;
}
