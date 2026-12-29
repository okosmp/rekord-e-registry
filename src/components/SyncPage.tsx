import { useEffect, useMemo, useRef, useState } from 'react';
import type { Archive, SourceStatus, Stats, SyncReport, SyncRun } from '../types';
import { api } from '../lib/api';
import { fmtDateTime, fmtNumber } from '../lib/format';

const TEMPLATE = `[
  {
    "year": 1981,
    "series": "E1",
    "body": "sedan4",
    "engine": "2.0 S",
    "engine_code": "20S",
    "color": "Saphirblau",
    "city": "Бремен",
    "country": "ФРГ",
    "price": 5400,
    "currency": "EUR",
    "mileage": 176000,
    "status": "for_sale",
    "source": "avito",
    "source_url": "https://example.com/listing/12345",
    "vin": "W0L00000000000000",
    "notes": "Один владелец с 1998 года, кузов без коррозии.",
    "features": ["оригинальная краска", "2 владельца"],
    "photos": []
  }
]`;

export default function SyncPage({
  sources,
  inbox,
  stats,
  toast,
  reload,
}: {
  sources: SourceStatus[];
  inbox: string;
  stats: Stats;
  toast: (msg: string, tone?: 'ok' | 'error') => void;
  reload: () => void;
}) {
  const [report, setReport] = useState<SyncReport | null>(null);
  const [runs, setRuns] = useState<SyncRun[]>([]);
  const [busy, setBusy] = useState(false);
  const [dryRun, setDryRun] = useState(false);
  const [payload, setPayload] = useState('');
  const [importDry, setImportDry] = useState(true);
  const [importResult, setImportResult] = useState<any>(null);
  const [archive, setArchive] = useState<Archive | null>(null);
  const [collecting, setCollecting] = useState(false);
  const [collectLog, setCollectLog] = useState<string[]>([]);
  const [cisBusy, setCisBusy] = useState(false);
  const [cisLog, setCisLog] = useState<string[]>([]);
  const [plate, setPlate] = useState('');
  const [plateResult, setPlateResult] = useState<any>(null);
  const [ngUrl, setNgUrl] = useState('');
  const [ngBusy, setNgBusy] = useState(false);
  const [ngResult, setNgResult] = useState<any>(null);
  const [ngCarId, setNgCarId] = useState('');
  const [ngPlate, setNgPlate] = useState('');
  const [ngPhotos, setNgPhotos] = useState('');
  const [ngManualBusy, setNgManualBusy] = useState(false);
  const [ngBatch, setNgBatch] = useState<any>(null);
  const [ngBatchBusy, setNgBatchBusy] = useState(false);
  const [backups, setBackups] = useState<{ name: string; size: number; mtime: string }[]>([]);
  const loadBackups = () => api.backups().then((r) => setBackups(r.files || [])).catch(() => {});
  useEffect(() => { loadBackups(); }, []);
  const [plateBusy, setPlateBusy] = useState(false);
  const [ocrText, setOcrText] = useState('');
  const [ocrPlates, setOcrPlates] = useState<string[]>([]);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrImage, setOcrImage] = useState<string | null>(null);
  const [crop, setCrop] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadRuns = () => api.runs().then((r) => setRuns(r.runs)).catch(() => {});
  useEffect(() => { loadRuns(); }, []);

  const loadArchive = () => api.archive().then(setArchive).catch(() => {});
  useEffect(() => { loadArchive(); }, []);

  const loadNgBatch = () => api.nomerogramBatch().then(setNgBatch).catch(() => {});
  const createBackup = async () => {
    try {
      const r = await api.createBackup();
      toast(`Бэкап создан: ${r.file}`);
      loadBackups();
    } catch (e: any) { toast(e.message, 'error'); }
  };
  useEffect(() => {
    loadNgBatch();
    const t = setInterval(() => { if (ngBatch?.job?.running) loadNgBatch(); }, 8000);
    return () => clearInterval(t);
  }, [ngBatch?.job?.running]);

  const startNgBatch = async (payload: { importOnly?: boolean; limit?: number }) => {
    setNgBatchBusy(true);
    try {
      await api.nomerogramBatchStart(payload);
      toast('Запущено: отчёт обновится по завершении');
      await loadNgBatch();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setNgBatchBusy(false);
    }
  };

  const runCollect = async () => {
    setCollecting(true);
    setCollectLog([]);
    try {
      const res = await api.collect();
      setCollectLog(res.report.log);
      toast(
        `Открытые источники: фото ${res.report.archive.photos}, справок ${res.report.archive.facts}`,
      );
      await loadArchive();
      reload();
      loadRuns();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setCollecting(false);
    }
  };

  const runNomerogramFetch = async () => {
    if (!ngUrl.trim()) return;
    setNgBusy(true);
    setNgResult(null);
    try {
      const res = await api.nomerogramFetch(ngUrl.trim());
      setNgResult(res);
      if (res.plate) setNgPlate(res.plate);
      if (res.carId) setNgCarId(res.carId);
      toast(res.count ? `Найдено фото: ${res.count}` : 'Фото на странице не найдены', res.count ? 'ok' : 'error');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setNgBusy(false);
    }
  };

  const runNomerogramImport = async () => {
    setNgManualBusy(true);
    try {
      const photos = ngPhotos.trim()
        ? ngPhotos.split(/\n+/).map((s) => s.trim()).filter(Boolean)
        : (ngResult?.photos || []);
      const res = await api.nomerogramImport({
        url: ngUrl.trim() || undefined,
        carId: ngCarId.trim() || undefined,
        plate: ngPlate.trim() || undefined,
        photos,
      });
      toast(`Добавлено фото: ${res.added} в запись ${res.car?.registry_no || ''}`);
      setNgResult(res);
      reload();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setNgManualBusy(false);
    }
  };

  const runPlateLookup = async () => {
    if (!plate.trim()) { toast('Введите номер', 'error'); return; }
    setPlateBusy(true);
    setPlateResult(null);
    try {
      const res = await api.plateLookup(plate.trim());
      setPlateResult(res);
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setPlateBusy(false); }
  };

  const handleOcrFile = (file?: File) => {
    if (!file) return;
    setOcrText('');
    setOcrPlates([]);
    setCrop(null);
    const reader = new FileReader();
    reader.onload = () => setOcrImage(String(reader.result));
    reader.onerror = () => toast('Не удалось прочитать файл', 'error');
    reader.readAsDataURL(file);
  };

  const runOcr = async (dataUrl: string) => {
    setOcrBusy(true);
    try {
      const res = await api.recognizePlate(dataUrl);
      setOcrText(res.text);
      setOcrPlates(res.plates || res.candidates || []);
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setOcrBusy(false); }
  };

  const cropAndRecognize = async () => {
    if (!ocrImage) return;
    const img = imgRef.current;
    if (!img) return;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
    if (crop) {
      // crop stored in display coords -> map to natural
      const scaleX = img.naturalWidth / img.clientWidth;
      const scaleY = img.naturalHeight / img.clientHeight;
      sx = Math.round(crop.x * scaleX);
      sy = Math.round(crop.y * scaleY);
      sw = Math.round(crop.w * scaleX);
      sh = Math.round(crop.h * scaleY);
      if (sw < 4 || sh < 4) { toast('Выделение слишком маленькое', 'error'); return; }
    }
    canvas.width = sw;
    canvas.height = sh;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    // лёгкое повышение контраста
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    await runOcr(dataUrl);
  };

  const onOverlayMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = overlayRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    setDragStart({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    setCrop(null);
  };
  const onOverlayMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!dragStart) return;
    const canvas = overlayRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    const x0 = Math.min(dragStart.x, x);
    const y0 = Math.min(dragStart.y, y);
    const w = Math.abs(x - dragStart.x);
    const h = Math.abs(y - dragStart.y);
    setCrop({ x: x0, y: y0, w, h });
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = '#ff3b30';
      ctx.lineWidth = 2;
      ctx.strokeRect(x0, y0, w, h);
      ctx.fillStyle = 'rgba(255,59,48,0.15)';
      ctx.fillRect(x0, y0, w, h);
    }
  };
  const onOverlayMouseUp = () => setDragStart(null);

  const runCis = async () => {
    setCisBusy(true);
    setCisLog([]);
    try {
      const res = await api.collect(['cis']);
      setCisLog(res.report.log);
      toast(`Россия и СНГ: +${res.report.cis?.added ?? 0} новых машин`);
      reload();
      loadRuns();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setCisBusy(false);
    }
  };

  const enabled = useMemo(() => sources.filter((s) => s.enabled).length, [sources]);

  const runSync = async (dry: boolean) => {
    setBusy(true);
    setReport(null);
    try {
      const res = await api.sync(dry);
      setReport(res.report);
      toast(
        dry
          ? `Проверка: +${res.report.added} / ~${res.report.updated}`
          : `Синхронизация: +${res.report.added} новых, ~${res.report.updated} обновлено`,
      );
      if (!dry) {
        reload();
        loadRuns();
      }
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const doImport = async (dry: boolean) => {
    if (!payload.trim()) {
      toast('Вставьте JSON или CSV с записями', 'error');
      return;
    }
    setBusy(true);
    setImportResult(null);
    try {
      const res = await api.importData(payload, dry);
      setImportResult(res);
      toast(dry ? 'Проверка импорта выполнена' : `Импорт: +${res.added}, ~${res.updated}, пропущено ${res.skipped}`);
      if (!dry) {
        reload();
        loadRuns();
      }
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (file?: File) => {
    if (!file) return;
    const text = await file.text();
    setPayload(text);
  };

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Автоматическое и ручное обновление</div>
        <h1>Обновление базы</h1>
        <p>
          Реестр пополняется двумя путями: вручную — через форму и импорт, и автоматически —
          конвейером, который опрашивает подключённые источники, приводит записи к единой схеме,
          находит дубликаты по VIN / ссылке / отпечатку и дописывает только реальные изменения.
        </p>
      </div>

      <div className="sync-grid">
        <section className="panel">
          <div className="panel-head">
            <h2>Источники</h2>
            <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
              активно: {enabled} / {sources.length}
            </span>
          </div>
          <div className="panel-body">
            <p>
              Локальные каналы работают без настройки. Площадки Avito, Drom, Auto.ru, Carspotter
              и Nomerogram подключаются через ваш сборщик, фид или импорт — включая сбор по
              госномеру и фотографии по номеру машины. Drive2.ru подключён как отдельный канал (соцсеть).
            </p>
            <div className="source-list">
              {sources.map((s) => (
                <div className="source-item" key={s.key}>
                  <span className={`source-dot ${s.enabled ? 'on' : ''}`} />
                  <div className="source-main">
                    <div className="source-name">
                      {s.label}
                      {s.site ? <a href={s.site} target="_blank" rel="noreferrer">сайт</a> : null}
                    </div>
                    <div className="source-desc">{s.description}</div>
                  </div>
                  <span className={`source-state ${s.enabled ? 'on' : ''}`}>
                    {s.enabled ? 'готов' : s.reason || 'не подключён'}
                  </span>
                </div>
              ))}
            </div>
            <div className="button-row">
              <button className="btn btn--primary" onClick={() => runSync(dryRun)} disabled={busy}>
                {busy ? 'Выполняется…' : dryRun ? 'Запустить проверку' : 'Запустить синхронизацию'}
              </button>
              <button className="btn btn--ghost" onClick={() => runSync(true)} disabled={busy}>
                Проверка без записи
              </button>
              <label className="checkline" style={{ marginLeft: 'auto' }}>
                <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
                dry-run по умолчанию
              </label>
            </div>
            <p className="form-hint" style={{ marginTop: 10 }}>
              Папка обмена: <span className="mono">{inbox}</span> — файлы .json/.csv импортируются
              и переносятся в processed/.
            </p>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Импорт и экспорт</h2>
            <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>JSON / CSV</span>
          </div>
          <div className="panel-body">
            <p>
              Вставьте массив записей или CSV с заголовками. Понимаются русские и английские имена
              полей, ключи <code>engine</code>, <code>год</code>, <code>цена</code> и т. п.
            </p>
            <textarea
              className="textarea-json"
              value={payload}
              onChange={(e) => setPayload(e.target.value)}
              placeholder="Вставьте JSON-массив или CSV…"
              spellCheck={false}
            />
            <div className="button-row">
              <button className="btn btn--sm btn--ghost" onClick={() => setPayload(TEMPLATE)}>
                Вставить шаблон
              </button>
              <button className="btn btn--sm btn--ghost" onClick={() => fileRef.current?.click()}>
                Загрузить файл
              </button>
              <input
                ref={fileRef} type="file" accept=".json,.csv,text/csv,application/json"
                style={{ display: 'none' }}
                onChange={(e) => onFile(e.target.files?.[0])}
              />
              <label className="checkline" style={{ marginLeft: 'auto' }}>
                <input type="checkbox" checked={importDry} onChange={(e) => setImportDry(e.target.checked)} />
                только проверить
              </label>
            </div>
            <div className="button-row">
              <button className="btn btn--primary" onClick={() => doImport(importDry)} disabled={busy}>
                {importDry ? 'Проверить импорт' : 'Импортировать'}
              </button>
              <a className="btn btn--ghost" href={api.exportUrl('csv')} download>Экспорт CSV</a>
              <a className="btn btn--ghost" href={api.exportUrl('json')} download>Экспорт JSON</a>
            </div>
            {importResult ? (
              <div style={{ marginTop: 14 }}>
                <div className="run-delta">
                  {importResult.dryRun ? 'проверка: ' : 'импортировано: '}
                  <b>+{importResult.added}</b> новых · <b>~{importResult.updated}</b> обновлено ·{' '}
                  {importResult.skipped} пропущено
                </div>
                <div className="run-list">
                  {importResult.results.slice(0, 12).map((r: any, i: number) => (
                    <div className="run-row" key={i} style={{ gridTemplateColumns: '70px 1fr' }}>
                      <span className={`run-status`}>{r.action}</span>
                      <span className="mono" style={{ fontSize: 10.5 }}>
                        {r.year ? `${r.year} · ` : ''}{r.body || ''}{r.engine ? ` · ${r.engine}` : ''}
                        {r.errors?.length ? ` — ${r.errors.join('; ')}` : ''}
                        {r.changes?.length ? ` — ${r.changes.join(', ')}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </section>
      </div>

      <div className="sync-grid" style={{ paddingTop: 0 }}>
        <section className="panel">
          <div className="panel-head">
            <h2>Журнал выполнения</h2>
            {report ? (
              <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                +{report.added} / ~{report.updated} / !{report.errors}
              </span>
            ) : null}
          </div>
          <div className="panel-body">
            {report ? (
              <div className="log-box">
                {report.log.map((line, i) => (
                  <div
                    key={i}
                    className={
                      line.includes('✕') ? 'log-line--err'
                        : line.startsWith('  +') || line.startsWith('  ~') ? 'log-line--ok'
                          : undefined
                    }
                  >
                    {line}
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted" style={{ fontSize: 12.5 }}>
                Запустите синхронизацию или проверку — здесь появится подробный журнал: какие
                источники опрошены, что добавлено, что обновлено и что пропущено.
              </p>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>История обновлений</h2>
            <button className="btn btn--sm btn--ghost" onClick={loadRuns}>Обновить</button>
          </div>
          <div className="panel-body">
            {runs.length ? (
              <div className="run-list">
                {runs.map((r) => (
                  <div className="run-row" key={r.id}>
                    <time>{fmtDateTime(r.started_at)}</time>
                    <span className="run-delta">
                      <b>+{fmtNumber(r.added)}</b> · ~{r.updated} · {r.skipped} проп.
                      {r.errors ? ` · !${r.errors}` : ''}
                      <span className="muted" style={{ marginLeft: 8 }}>{r.sources || '—'}</span>
                    </span>
                    <span className="run-status">{r.status}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted" style={{ fontSize: 12.5 }}>
                Запусков пока не было. Первый запуск создаст запись в журнале.
              </p>
            )}
          </div>
        </section>
      </div>

      <div className="sync-grid" style={{ paddingTop: 0 }}>
        <section className="panel">
          <div className="panel-head">
            <h2>Россия и СНГ</h2>
            <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
              {stats.cis} из {stats.total} записей
            </span>
          </div>
          <div className="panel-body">
            <p>
              В России и СНГ нет открытого реестра зарегистрированных машин: государственный реестр
              выдаёт выписку только по VIN. Поэтому машины из России и СНГ приходят из нескольких каналов.
            </p>
            <div className="source-list">
              <div className="source-item">
                <span className="source-dot on" />
                <div className="source-main">
                  <div className="source-name">Kufar · объявления, Беларусь</div>
                  <div className="source-desc">Публичный поиск в категории «легковые авто»: город, цена в BYN, пробег, цвет и фото. Реальные машины 1977–1986 из СНГ.</div>
                </div>
              </div>
              <div className="source-item">
                <span className="source-dot on" />
                <div className="source-main">
                  <div className="source-name">Форум OpelRekord.ru · раздел «Мой Opel Rekord»</div>
                  <div className="source-desc">Главный русскоязычный клуб: год, кузов, мотор, цвет, город и владелец из темы, фото из вложений форума. Собираем только то, что написано в теме; темы без года пропускаем.</div>
                </div>
              </div>
              <div className="source-item">
                <span className="source-dot on" />
                <div className="source-main">
                  <div className="source-name">Импорт CSV / JSON</div>
                  <div className="source-desc">Для России основной путь: выгрузка объявлений Drom, Avito, Auto.ru, «Колеса» — год, город, цена, пробег, ссылка и фото списком.</div>
                </div>
              </div>
              <div className="source-item">
                <span className="source-dot on" />
                <div className="source-main">
                  <div className="source-name">Drive2.ru · социальная сеть автомобилистов</div>
                  <div className="source-desc">Бортовые журналы Opel Rekord E: год, двигатель, мощность, КПП, привод, город и владелец, фото с CDN. Только машины из России и СНГ по адресу владельца.</div>
                </div>
              </div>
              <div className="source-item">
                <span className="source-dot on" />
                <div className="source-main">
                  <div className="source-name">Auto.RIA (UA) · объявления, Украина</div>
                  <div className="source-desc">Открытые объявления о продаже Opel Rekord E на Auto.RIA: год, госномер, город, кузов, объём и фото. Только машины 1977–1986.</div>
                </div>
              </div>
              <div className="source-item">
                <span className="source-dot on" />
                <div className="source-main">
                  <div className="source-name">OldCarFoto.ru · фотогалерея по госномерам</div>
                  <div className="source-desc">Реальные машины из СНГ с гос. номером, регионом, годом выпуска и фотографиями. Собирается без ключей, только СНГ.</div>
                </div>
              </div>
              <div className="source-item">
                <span className="source-dot on" />
                <div className="source-main">
                  <div className="source-name">Nomerogram.ru · фото по госномеру</div>
                  <div className="source-desc">Архивные снимки машин разных лет по госномеру. Пакетная проверка всех номеров реестра — блок ниже.</div>
                </div>
              </div>
              <div className="source-item">
                <span className={`source-dot ${sources.some((s) => s.key === 'feed' && s.enabled) ? 'on' : ''}`} />
                <div className="source-main">
                  <div className="source-name">Свой сборщик · REKORD_PROXY_URL</div>
                  <div className="source-desc">Если у вас есть официальный доступ или прокси к площадкам — конвейер примет их ответ как обычный источник.</div>
                </div>
              </div>
            </div>
            <div className="button-row">
              <button className="btn btn--primary" onClick={runCis} disabled={cisBusy}>
                {cisBusy ? 'Собираю…' : 'Собрать машины из СНГ'}
              </button>
              <a className="btn btn--ghost" href="#/">Открыть реестр</a>
            </div>
            {cisLog.length ? (
              <div className="log-box">
                {cisLog.map((line, i) => (
                  <div key={i} className={line.includes('ошибка') ? 'log-line--err' : 'log-line--ok'}>{line}</div>
                ))}
              </div>
            ) : null}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Что уже есть по странам</h2>
          </div>
          <div className="panel-body">
            {stats.byCountry.length ? (
              <div className="run-list">
                {stats.byCountry.map((row) => (
                  <div className="run-row" key={row.country} style={{ gridTemplateColumns: '1fr 80px' }}>
                    <span>{row.country}</span>
                    <span className="run-delta"><b>{fmtNumber(row.count)}</b></span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted" style={{ fontSize: 12.5 }}>Страны пока не указаны ни у одной записи.</p>
            )}
            <p className="form-hint" style={{ marginTop: 10 }}>
              Шаблон для России и СНГ: <span className="mono">examples/cis-cars.csv</span>. Строки из
              него можно вставить в поле импорта выше.
            </p>
          </div>
        </section>
      </div>

      <div className="sync-grid" style={{ paddingTop: 0 }}>
        <section className="panel">
          <div className="panel-head">
            <h2>Сбор из браузера (закладка)</h2>
            <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>Drom · Avito · Auto.ru · Drive2</span>
          </div>
          <div className="panel-body">
            <p>
              Если площадка блокирует сервер (429 / «проблема с IP»), соберите запись вручную:
              откройте объявление в браузере, нажмите закладку — она вытащит из страницы ссылку,
              заголовок, фото, цену и год, спросит недостающее (кузов, город) и скопирует JSON в буфер.
              Затем вставьте его в поле «Импорт и экспорт» выше и нажмите «Проверить» /
              «Импортировать». Запись получит источник по домену страницы (drom / avito / auto_ru / drive2).
            </p>
            <details style={{ marginTop: 8 }}>
              <summary className="muted" style={{ fontSize: 12, cursor: 'pointer' }}>Как установить закладку</summary>
              <ol style={{ fontSize: 12, lineHeight: 1.7, paddingLeft: 18, marginTop: 6 }}>
                <li>Создайте новую закладку в браузере (любую страницу).</li>
                <li>Откройте её свойства и замените адрес на код ниже (начинается с <span className="mono">javascript:</span>).</li>
                <li>Сохраните. На странице объявления нажмите закладку — появится окно с подтверждением.</li>
              </ol>
            </details>
            <pre className="mono" style={{ fontSize: 10, whiteSpace: 'pre-wrap', marginTop: 10, padding: 8, background: 'var(--panel-2, #f3f3f3)', borderRadius: 6, maxHeight: 220, overflow: 'auto' }}>
{`javascript:(function(){var url=location.href;var host=location.hostname;var source='manual';if(/drom\.ru/i.test(host))source='drom';else if(/avito\.ru/i.test(host))source='avito';else if(/auto\.ru/i.test(host))source='auto_ru';else if(/drive2\.ru/i.test(host))source='drive2';var title=(document.querySelector('meta[property="og:title"]')||{}).content||document.title||'';var img=(document.querySelector('meta[property="og:image"]')||{}).content||'';var text=document.body?document.body.innerText:'';var ym=text.match(/\b(197[7-9]|198[0-6])\b/);var year=ym?ym[1]:'';if(!year){year=prompt('Год выпуска (1977-1986):','');if(!year)return;}var pm=text.match(/(\d[\d\s]{2,})\s*(₽|руб|RUB|€|EUR|\$|USD)/i);var price=pm?pm[1].replace(/\s/g,''):'';var body=prompt('Кузов: sedan2 / sedan4 / caravan3 / caravan5','sedan4');if(!body)return;var city=prompt('Город (можно пусто):','')||'';var rec={year:Number(year),body:body,source:source,source_url:url,notes:title,photos:img?[img]:[],price:price?Number(price):null,city:city,status:'for_sale'};var json=JSON.stringify([rec],null,2);if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(json).then(function(){alert('Скопировано '+ (img?1:0) +' фото. Вставьте JSON в «Импорт и экспорт» и нажмите «Проверить».');});}else{prompt('Скопируйте JSON:',json);}})();`}
            </pre>
            <p className="form-hint" style={{ marginTop: 8 }}>
              После импорта откройте карточку машины и дополните мотор, цвет, пробег, VIN и цену —
              закладка собирает только то, что есть на странице. Повторный запуск на той же странице
              не создаст дубль: импорт найдёт запись по <span className="mono">source_url</span> и обновит её.
            </p>
          </div>
        </section>
      </div>

      <div className="sync-grid" style={{ paddingTop: 0 }}>
        <section className="panel">
          <div className="panel-head">
            <h2>Гос. номера (ГРЗ)</h2>
            <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>Россия · приоритет</span>
          </div>
          <div className="panel-body">
            <p>
              Систематизация машин по госномеру: поиск по номеру в реестре и в открытых базах,
              распознавание номера на фотографии (OCR, экспериментально). Для РФ открытого
              реестра ТС нет — номер проверяется по нашим записям и по внешним сервисам.
              Найдя машину по номеру, можно подтянуть её фотографии разных лет (Nomerogram,
              OldCarFoto) и добавить в запись — галерея покажет их в хронологическом порядке.
            </p>
            <div className="field" style={{ marginBottom: 8 }}>
              <label>Номер</label>
              <input type="text" value={plate} onChange={(e) => setPlate(e.target.value)} placeholder="А 158 НМ 22" />
            </div>
            <div className="button-row">
              <button className="btn btn--primary" onClick={runPlateLookup} disabled={plateBusy}>
                {plateBusy ? 'Ищу…' : 'Найти по номеру'}
              </button>
            </div>
            {plateResult ? (
              <div style={{ marginTop: 10 }}>
                <div className="run-delta">
                  {plateResult.cars?.length ? `в реестре: ${plateResult.cars.length}` : 'в реестре не найдено'}
                </div>
                {plateResult.cars?.length ? (
                  <div className="run-list">
                    {plateResult.cars.map((c: any) => (
                      <div className="run-row" key={c.id} style={{ gridTemplateColumns: '1fr 120px' }}>
                        <span>{c.plate} · {c.year} · {c.city || '—'}</span>
                        <a href={`#/car/${c.id}`} className="btn btn--sm btn--ghost">открыть</a>
                      </div>
                    ))}
                  </div>
                ) : null}
                <div className="run-list" style={{ marginTop: 8 }}>
                  {(plateResult.links || []).map((l: any) => (
                    <div className="run-row" key={l.url} style={{ gridTemplateColumns: '1fr' }}>
                      <a href={l.url} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>{l.label}</a>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <h3 style={{ marginTop: 14 }}>Распознавание номера на фото</h3>
            <input
              type="file" accept="image/*"
              onChange={(e) => handleOcrFile(e.target.files?.[0])}
              disabled={ocrBusy}
            />
            {ocrImage ? (
              <div style={{ position: 'relative', marginTop: 8, display: 'inline-block', maxWidth: '100%' }}>
                <img
                  ref={imgRef}
                  src={ocrImage}
                  alt="plate"
                  style={{ maxWidth: '100%', display: 'block', borderRadius: 6 }}
                  onLoad={() => {
                    const img = imgRef.current;
                    const canvas = overlayRef.current;
                    if (img && canvas) {
                      canvas.width = img.clientWidth;
                      canvas.height = img.clientHeight;
                    }
                  }}
                />
                <canvas
                  ref={overlayRef}
                  style={{ position: 'absolute', top: 0, left: 0, cursor: 'crosshair', touchAction: 'none' }}
                  onMouseDown={onOverlayMouseDown}
                  onMouseMove={onOverlayMouseMove}
                  onMouseUp={onOverlayMouseUp}
                  onMouseLeave={onOverlayMouseUp}
                />
              </div>
            ) : null}
            <p className="muted" style={{ fontSize: 11, marginTop: 4 }}>
              Выделите мышью область с номером на фото (перетаскиванием). Если ничего не выделено — распознаётся весь снимок.
            </p>
            <div className="button-row" style={{ marginTop: 6 }}>
              <button className="btn btn--primary btn--sm" onClick={cropAndRecognize} disabled={ocrBusy || !ocrImage}>
                {ocrBusy ? 'Распознаю…' : 'Распознать выделенную область'}
              </button>
              {crop ? (
                <button className="btn btn--ghost btn--sm" onClick={() => { setCrop(null); const c = overlayRef.current; if (c) c.getContext('2d')?.clearRect(0,0,c.width,c.height); }}>
                  Сбросить выделение
                </button>
              ) : null}
            </div>
            {ocrBusy ? <p className="muted" style={{ fontSize: 12 }}>Распознаю…</p> : null}
            {ocrPlates.length ? (
              <div className="run-delta" style={{ marginTop: 8 }}>
                Найденные номера: <b>{ocrPlates.join(', ')}</b>
              </div>
            ) : null}
            {ocrText ? (
              <details style={{ marginTop: 8 }}>
                <summary className="muted" style={{ fontSize: 12, cursor: 'pointer' }}>Распознанный текст</summary>
                <pre className="mono" style={{ fontSize: 10, whiteSpace: 'pre-wrap', marginTop: 4 }}>{ocrText}</pre>
              </details>
            ) : null}
            <p className="form-hint" style={{ marginTop: 8 }}>
              OCR работает по всей фотографии и даёт приблизительный результат; для точности
              лучше загружать кадр, где номер занимает большую часть снимка.
            </p>
          </div>
        </section>
      </div>

      <div className="sync-grid" style={{ paddingTop: 0 }}>
        <section className="panel">
          <div className="panel-head">
            <h2>Nomerogram.ru — фото по госномеру</h2>
            <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>по номеру машины</span>
          </div>
          <div className="panel-body">
            <p>
              Nomerogram накапливает фотографии машин по госномеру из объявлений, соцсетей и новостей —
              это позволяет собрать снимки разных лет и добавить их в запись (галерея покажет их в
              хронологическом порядке). Прямой запрос с сервера часто блокируется (403). Ниже — два способа:
            </p>
            <ul style={{ fontSize: 12, lineHeight: 1.6, paddingLeft: 18 }}>
              <li>
                <b>По ссылке на страницу машины.</b> Откройте nomerogram.ru, найдите машину по номеру,
                скопируйте адрес страницы (вида <span className="mono">nomerogram.ru/e/…</span>) и вставьте ниже —
                реестр сам вытащит номер и фото.
              </li>
              <li>
                <b>Вручную.</b> Если страница не грузится, вставьте список URL фотографий (по одному на строку)
                и номер/ID машины — они добавятся в запись.
              </li>
            </ul>
            <div className="field" style={{ marginBottom: 8 }}>
              <label>URL страницы Nomerogram</label>
              <input type="text" value={ngUrl} onChange={(e) => setNgUrl(e.target.value)} placeholder="https://www.nomerogram.ru/e/123456-abcdef/" />
            </div>
            <div className="button-row">
              <button className="btn btn--primary btn--sm" onClick={runNomerogramFetch} disabled={ngBusy || !ngUrl.trim()}>
                {ngBusy ? 'Загружаю…' : 'Загрузить данные со страницы'}
              </button>
            </div>
            {ngResult ? (
              <div style={{ marginTop: 10 }}>
                <div className="run-delta">
                  Номер: <b>{ngResult.plate || '—'}</b> · фото: {ngResult.count || 0}
                  {ngResult.carId ? ` · найдена в реестре: ${ngResult.registryNo}` : ' · в реестре не найдено'}
                </div>
                {ngResult.photos?.length ? (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, marginTop: 8 }}>
                    {ngResult.photos.slice(0, 12).map((u: string, i: number) => (
                      <img key={i} src={u} alt="" style={{ width: '100%', aspectRatio: '4/3', objectFit: 'cover', borderRadius: 4 }} loading="lazy" />
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <h3 style={{ marginTop: 14 }}>Добавить фото в запись</h3>
            <div className="field" style={{ marginBottom: 8 }}>
              <label>ID машины в реестре (или номер)</label>
              <input type="text" value={ngCarId} onChange={(e) => setNgCarId(e.target.value)} placeholder="ID записи или госномер" />
            </div>
            <div className="field" style={{ marginBottom: 8 }}>
              <label>Госномер (если нет ID)</label>
              <input type="text" value={ngPlate} onChange={(e) => setNgPlate(e.target.value)} placeholder="М 480 РТ 61" />
            </div>
            <div className="field" style={{ marginBottom: 8 }}>
              <label>URL фотографий (по одному на строку)</label>
              <textarea
                value={ngPhotos}
                onChange={(e) => setNgPhotos(e.target.value)}
                rows={6}
                placeholder="https://s.nomerogram.ru/photo/…jpg"
              />
            </div>
            <div className="button-row">
              <button className="btn btn--primary btn--sm" onClick={runNomerogramImport} disabled={ngManualBusy}>
                {ngManualBusy ? 'Добавляю…' : 'Добавить фото в запись'}
              </button>
            </div>
            <p className="form-hint" style={{ marginTop: 8 }}>
              Если указан URL страницы, фото возьмутся с неё автоматически; иначе — из поля выше.
              Фото добавляются с подписью «Nomerogram.ru»; год можно проставить позже в карточке машины.
            </p>
            <details style={{ marginTop: 10 }}>
              <summary className="muted" style={{ fontSize: 12, cursor: 'pointer' }}>Закладка для сбора в один клик</summary>
              <p className="muted" style={{ fontSize: 11, marginTop: 6 }}>
                Сохраните ссылку ниже как закладку в браузере. На странице машины в Nomerogram нажмите её —
                в буфер обмена скопируется JSON с номером и адресами фото; затем вставьте его в поле импорта
                (или отправьте на <span className="mono">POST /api/nomerogram/import</span>).
              </p>
              <pre className="mono" style={{ fontSize: 10, whiteSpace: 'pre-wrap', marginTop: 6, padding: 8, background: 'var(--panel-2, #f3f3f3)', borderRadius: 6 }}>
{`javascript:(function(){var t=document.title||'';var m=t.match(/Номер\s+([A-ZА-Я0-9]+)/i);var plate=m?m[1]:'';var imgs=Array.from(document.querySelectorAll('img')).map(i=>i.src).filter(s=>s.includes('nomerogram.ru/photo'));var u=Array.from(new Set(imgs));var d=JSON.stringify({plate:plate,photos:u});navigator.clipboard.writeText(d).then(function(){alert('Скопировано: '+u.length+' фото, номер '+plate);});})();`}
              </pre>
            </details>
          </div>
        </section>
      </div>

      <div className="sync-grid" style={{ paddingTop: 0 }}>
        <section className="panel">
          <div className="panel-head">
            <h2>Пакетный сбор: Номерограм по всем номерам</h2>
            <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
              {ngBatch?.report?.generatedAt ? fmtDateTime(ngBatch.report.generatedAt) : 'отчёт не собран'}
            </span>
          </div>
          <div className="panel-body">
            <p>
              Проверяет каждый госномер реестра сразу тремя каналами: прямой запрос к Nomerogram (сайт
              закрыт антиботом и отдаёт 403), архивные копии страниц из Wayback Machine и поиск по номеру.
              Найденные страницы импортируются в карточку машины, а в отчёте по каждому номеру видно, что получилось.
            </p>
            <div className="button-row">
              <button className="btn btn--primary btn--sm" onClick={() => startNgBatch({ importOnly: true })} disabled={ngBatchBusy || ngBatch?.job?.running}>
                {ngBatch?.job?.running ? 'Идёт сбор…' : 'Пересобрать отчёт'}
              </button>
              <button className="btn btn--ghost btn--sm" onClick={() => startNgBatch({ limit: 500 })} disabled={ngBatchBusy || ngBatch?.job?.running}>
                Сканировать архив (порция 500)
              </button>
              <button className="btn btn--ghost btn--sm" onClick={loadNgBatch}>Обновить</button>
            </div>
            {ngBatch?.report ? (
              <div style={{ marginTop: 10 }}>
                <div className="run-delta">
                  Номеров: {ngBatch.report.totals.plates} · найдено и импортировано: {ngBatch.report.totals.imported}
                  {' '}· фото добавлено: {ngBatch.report.totals.photosAdded}
                  {' '}· нет страницы: {ngBatch.report.totals.notInNomerogram}
                  {' '}· страница без архива: {ngBatch.report.totals.pageKnownNoArchive}
                  {' '}· не проверено: {ngBatch.report.totals.notChecked}
                </div>
                {ngBatch.report.entries.filter((e: any) => e.pageUrl).length ? (
                  <ul style={{ fontSize: 12, lineHeight: 1.7, paddingLeft: 18, marginTop: 8 }}>
                    {ngBatch.report.entries.filter((e: any) => e.pageUrl).map((e: any) => (
                      <li key={e.plate}>
                        <b>{e.plate}</b> — {e.status === 'imported' ? `импортировано фото: ${e.added}` : e.note || e.status}
                        {e.pageUrl ? <> · <a href={e.pageUrl} target="_blank" rel="noreferrer">страница</a></> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <details style={{ marginTop: 8 }}>
                  <summary className="muted" style={{ fontSize: 12, cursor: 'pointer' }}>
                    Все номера и статусы ({ngBatch.report.entries.length})
                  </summary>
                  <table style={{ width: '100%', fontSize: 11, marginTop: 6, borderCollapse: 'collapse' }}>
                    <tbody>
                      {ngBatch.report.entries.map((e: any) => (
                        <tr key={e.plate} style={{ borderBottom: '1px solid var(--line, #eee)' }}>
                          <td className="mono" style={{ padding: '3px 6px', whiteSpace: 'nowrap' }}>{e.plate}</td>
                          <td style={{ padding: '3px 6px' }}>
                            {e.status === 'imported' ? 'импортировано'
                              : e.status === 'already-imported' ? 'фото уже были'
                              : e.status === 'not-in-nomerogram' ? 'страницы нет в Номерограме'
                              : e.status === 'page-known-no-archive' ? 'страница есть, архивной копии нет'
                              : e.status === 'not-checked' ? 'не проверено'
                              : e.status}
                            {e.region ? ` · ${e.region}` : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
                {ngBatch.search ? (
                  <p className="form-hint" style={{ marginTop: 8 }}>
                    Поиск по номерам: проверено {ngBatch.search.checked} номеров ({ngBatch.search.method}).
                    {' '}Архивный индекс: {ngBatch.report.archive?.plates ?? 0} номеров,
                    разобрано страниц архива {ngBatch.report.archive?.scanned ?? 0}
                    {ngBatch.report.archive?.pages ? ` из ${ngBatch.report.archive.pages}` : ''} —
                    полный проход архива идёт порциями (Wayback ограничивает частоту).
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="form-hint" style={{ marginTop: 8 }}>
                Отчёт ещё не сформирован — нажмите «Пересобрать отчёт».
              </p>
            )}
            {ngBatch?.log ? (
              <details style={{ marginTop: 8 }}>
                <summary className="muted" style={{ fontSize: 12, cursor: 'pointer' }}>Лог последнего запуска</summary>
                <pre className="mono" style={{ fontSize: 10, whiteSpace: 'pre-wrap', marginTop: 6 }}>{ngBatch.log}</pre>
              </details>
            ) : null}
          </div>
        </section>
      </div>

      <div className="sync-grid" style={{ paddingTop: 0 }}>
        <section className="panel">
          <div className="panel-head">
            <h2>Открытые архивы</h2>
            <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
              {archive
                ? `${archive.stats.photos} фото · ${archive.stats.facts} справок`
                : 'не собран'}
            </span>
          </div>
          <div className="panel-body">
            <p>
              Фотографии модели и справка по поколению берутся из Wikimedia Commons и Wikipedia —
              только свободные лицензии (CC0, CC BY, CC BY-SA), с сохранением автора и ссылки
              на файл. Сами машины приходят из открытого реестра RDW.
            </p>
            <div className="button-row">
              <button className="btn btn--primary" onClick={runCollect} disabled={collecting}>
                {collecting ? 'Собираю…' : 'Собрать фото и справку'}
              </button>
              <a className="btn btn--ghost" href="#/models">Смотреть архив</a>
            </div>
            <p className="form-hint" style={{ marginTop: 10 }}>
              RDW собирается обычной синхронизацией выше — это включённый источник «RDW Open Data».
              Из терминала: <span className="mono">npm run collect</span>.
            </p>
            {collectLog.length ? (
              <div className="log-box">
                {collectLog.map((line, i) => (
                  <div key={i} className={line.includes('ошибка') ? 'log-line--err' : 'log-line--ok'}>{line}</div>
                ))}
              </div>
            ) : null}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Как собирать легально</h2>
          </div>
          <div className="panel-body">
            <p>
              Принцип простой: открытые API и лицензии. Три канала подключаются без ключей,
              остальные — через ваш сборщик или импорт.
            </p>
            <div className="source-list">
              <div className="source-item">
                <span className="source-dot on" />
                <div className="source-main">
                  <div className="source-name">RDW Open Data · CC0</div>
                  <div className="source-desc">Socrata API: реальные машины с датой регистрации, кузовом, цветом и мотором. Только Нидерланды.</div>
                </div>
              </div>
              <div className="source-item">
                <span className="source-dot on" />
                <div className="source-main">
                  <div className="source-name">Wikimedia Commons · свободные лицензии</div>
                  <div className="source-desc">Фото модели вместе с автором и лицензией — именно модельный архив, не выдумка про конкретную машину.</div>
                </div>
              </div>
              <div className="source-item">
                <span className="source-dot on" />
                <div className="source-main">
                  <div className="source-name">Wikipedia · CC BY-SA</div>
                  <div className="source-desc">Справка по поколению на ru/en/de со ссылкой на статью.</div>
                </div>
              </div>
              <div className="source-item">
                <span className={`source-dot ${sources.some((s) => s.key === 'feed' && s.enabled) ? 'on' : ''}`} />
                <div className="source-main">
                  <div className="source-name">Фид и прокси · ваши данные</div>
                  <div className="source-desc">Avito, Drom, Auto.ru, Drive2, Carspotter и Nomerogram — через ваш сборщик (REKORD_PROXY_URL), внешний фид (REKORD_FEED_URL), импорт CSV/JSON или по госномеру через открытые базы. Фото по номеру машины собираются через Nomerogram/OldCarFoto.</div>
                </div>
              </div>
            </div>
            <p className="form-hint" style={{ marginTop: 10 }}>
              Дедупликация: внешний id источника → VIN → ссылка → отпечаток «год + кузов + мотор + цвет + город».
            </p>
          </div>
        </section>
      </div>

      <div className="sync-grid" style={{ paddingTop: 0 }}>
        <section className="panel">
          <div className="panel-head">
            <h2>Резервные копии базы</h2>
            <button className="btn btn--sm btn--ghost" onClick={loadBackups}>Обновить</button>
          </div>
          <div className="panel-body">
            <p className="muted" style={{ fontSize: 12 }}>
              Создание бэкапа — через SQLite VACUUM INTO. Восстановление выполняется локально командой
              <span className="mono"> npm run restore -- data/backups/имя.db</span> при остановленном сервере.
            </p>
            <div className="button-row" style={{ marginTop: 8 }}>
              <button className="btn btn--primary btn--sm" onClick={createBackup}>Создать бэкап</button>
            </div>
            {backups.length ? (
              <div className="run-list" style={{ marginTop: 10 }}>
                {backups.slice(0, 10).map((b) => (
                  <div className="run-row" key={b.name} style={{ gridTemplateColumns: '1fr 90px' }}>
                    <span className="mono" style={{ fontSize: 11 }}>{b.name}</span>
                    <span className="muted" style={{ fontSize: 11 }}>{Math.round(b.size / 1024)} КБ</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>Бэкапов пока нет.</p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
