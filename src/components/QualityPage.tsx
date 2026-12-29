import { useEffect, useMemo, useState } from 'react';
import type { Car, CvDuplicateReport, DataLossItem, MergeConflict, PhotoDuplicateReport, ReusedPhotoGroup, VinAudit } from '../types';
import { go } from '../lib/router';
import { api } from '../lib/api';
import { photoSrc } from '../lib/photoUrl';

export default function QualityPage({ cars, toast, reload }: { cars: Car[]; toast?: (msg: string, tone?: 'ok' | 'error') => void; reload?: () => void }) {
  const [filling, setFilling] = useState(false);
  const [vinAudit, setVinAudit] = useState<VinAudit | null>(null);
  const [reused, setReused] = useState<ReusedPhotoGroup[] | null>(null);
  const [photoDups, setPhotoDups] = useState<PhotoDuplicateReport | null>(null);
  const [cvDups, setCvDups] = useState<CvDuplicateReport | null>(null);
  const [conflicts, setConflicts] = useState<MergeConflict[] | null>(null);
  const [dataLoss, setDataLoss] = useState<DataLossItem[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.vinAudit()
      .then((data) => { if (!cancelled) setVinAudit(data); })
      .catch(() => { /* аудит не критичен для страницы */ });
    api.reusedPhotos()
      .then((data) => { if (!cancelled) setReused(data.groups); })
      .catch(() => { if (!cancelled) setReused([]); });
    api.photoDuplicates()
      .then((data) => { if (!cancelled) setPhotoDups(data); })
      .catch(() => { if (!cancelled) setPhotoDups({ within: [], acrossUrl: [], acrossPhash: [] }); });
    api.cvDuplicates(10)
      .then((data) => { if (!cancelled) setCvDups(data); })
      .catch(() => { if (!cancelled) setCvDups({ threshold: 10, total: 0, exactDhash: [], colorGroups: [], nearDhash: [] }); });
    api.conflicts(false)
      .then((data) => { if (!cancelled) setConflicts(data.conflicts); })
      .catch(() => { if (!cancelled) setConflicts([]); });
    api.dataLoss()
      .then((data) => { if (!cancelled) setDataLoss(data.items); })
      .catch(() => { if (!cancelled) setDataLoss([]); });
    return () => { cancelled = true; };
  }, []);
  const metrics = useMemo(() => {
    const total = cars.length;
    const noPlate = cars.filter((c) => !c.plate).length;
    const noPhoto = cars.filter((c) => !(c.photos && c.photos.length)).length;
    const noVin = cars.filter((c) => !c.vin).length;
    const noColorName = cars.filter((c) => !c.color_name).length;
    const noColorSimple = cars.filter((c) => !c.color_simple).length;
    const noEngine = cars.filter((c) => !c.engine_code && !c.engine_label).length;
    const noCity = cars.filter((c) => !c.city).length;
    const noCityWithPlate = cars.filter((c) => !c.city && c.plate).length;
    const noCountry = cars.filter((c) => !c.country).length;
    const noMileage = cars.filter((c) => c.mileage === null || c.mileage === undefined).length;
    const noPrice = cars.filter((c) => c.price === null || c.price === undefined).length;
    const ready = cars.filter((c) => c.plate && c.photos && c.photos.length).length;
    return {
      total, noPlate, noPhoto, noVin, noColorName, noColorSimple, noEngine, noCity, noCityWithPlate, noCountry, noMileage, noPrice, ready,
    };
  }, [cars]);

  const todo = useMemo(() => {
    return cars
      .filter((c) => !c.plate && c.photos && c.photos.length)
      .sort((a, b) => (b.photos?.length || 0) - (a.photos?.length || 0));
  }, [cars]);

  const pct = (n: number) => (metrics.total ? Math.round((n / metrics.total) * 100) : 0);

  const row = (label: string, count: number, hint: string, action?: { label: string; onClick: () => void }) => (
    <tr>
      <td>{label}</td>
      <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{count}</td>
      <td style={{ textAlign: 'right', opacity: 0.6, fontSize: 12 }}>{pct(count)}%</td>
      <td style={{ fontSize: 12, opacity: 0.7 }}>{hint}</td>
      <td>{action ? <button className="btn btn--sm btn--ghost" onClick={action.onClick}>{action.label}</button> : null}</td>
    </tr>
  );

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Качество данных</div>
        <h1>Что требует внимания</h1>
        <p>
          Сводка по пропускам и несогласованностям в реестре. Каждая строка — очередь работ:
          нажмите действие, чтобы открыть отфильтрованный реестр или страницу слияния.
        </p>
      </div>

      <div className="statstrip" style={{ marginBottom: 24 }}>
        <div className="stat">
          <div className="stat-value">{metrics.total}</div>
          <div className="stat-label">записей</div>
        </div>
        <div className="stat">
          <div className="stat-value">{metrics.ready}</div>
          <div className="stat-label">с номером и фото</div>
        </div>
        <div className="stat">
          <div className="stat-value">{metrics.noPlate}</div>
          <div className="stat-label">без госномера</div>
        </div>
        <div className="stat">
          <div className="stat-value">{metrics.noPhoto}</div>
          <div className="stat-label">без фото</div>
        </div>
      </div>

      <section className="panel" style={{ marginBottom: 24 }}>
        <div className="panel-head"><h2>Пропуски полей</h2></div>
        <div className="panel-body">
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ textAlign: 'left', opacity: 0.6, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                <th style={{ padding: '6px 4px' }}>Поле</th>
                <th style={{ padding: '6px 4px', textAlign: 'right' }}>Без значения</th>
                <th style={{ padding: '6px 4px', textAlign: 'right' }}>%</th>
                <th style={{ padding: '6px 4px' }}>Комментарий</th>
                <th style={{ padding: '6px 4px' }}></th>
              </tr>
            </thead>
            <tbody>
              {row('Гос. номер (ГРЗ)', metrics.noPlate, 'Главный идентификатор; можно распознать по фото', { label: 'Разметить', onClick: () => go('#/annotate') })}
              {row('Фотографии', metrics.noPhoto, 'Без фото номер не распознать', { label: 'Без фото', onClick: () => go('#/registry?photo=without') })}
              {row('VIN / номер кузова', metrics.noVin, 'Сверка с декодером VIN', undefined)}
              {row('Заводской цвет', metrics.noColorName, 'Заводское название цвета', undefined)}
              {row('Цвет (простой)', metrics.noColorSimple, 'Простое название для поиска', { label: 'Без цвета', onClick: () => go('#/registry?colorSimple=') })}
              {row('Двигатель', metrics.noEngine, 'Код/обозначение мотора', undefined)}
              {row('Город', metrics.noCity, `Место съёмки/регистрации. ${metrics.noCityWithPlate} машин с номером, но без региона — можно заполнить по ГРЗ`, { label: filling ? 'Заполнение…' : 'Заполнить по номеру', onClick: async () => {
                if (filling) return;
                setFilling(true);
                try {
                  const r = await api.fillRegions();
                  toast?.(`Заполнено регионов: ${r.filled} из ${r.total}`);
                  reload?.();
                } catch (e: any) {
                  toast?.(e.message, 'error');
                } finally {
                  setFilling(false);
                }
              } })}
              {row('Страна', metrics.noCountry, 'Страна происхождения/учёта', undefined)}
              {row('Пробег', metrics.noMileage, 'Километраж', undefined)}
              {row('Цена', metrics.noPrice, 'Указанная цена', undefined)}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel" style={{ marginBottom: 24 }}>
        <div className="panel-head">
          <h2>VIN и номера кузова</h2>
          <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>
            {vinAudit ? `${vinAudit.total} значений` : 'проверка…'}
          </span>
        </div>
        <div className="panel-body">
          {!vinAudit ? (
            <p className="muted">Проверяем VIN по базе…</p>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 12, fontSize: 13 }}>
                <span><strong>{vinAudit.vin}</strong> полных VIN (17 символов)</span>
                <span><strong>{vinAudit.chassis}</strong> номеров кузова / коротких значений</span>
                <span><strong>{vinAudit.yearMismatch}</strong> расхождений года с VIN</span>
                <span><strong>{vinAudit.invalid}</strong> нераспознанных</span>
              </div>
              <p style={{ fontSize: 13, marginBottom: 10 }}>
                VIN проверяется офлайн: код завода (WMI), год по 10-му символу и контрольная цифра.
                Короткие значения у записей oldcarfoto и platesmania — это номер кузова, а не VIN;
                они собраны отдельно, чтобы не мешать сверке.
              </p>
              {vinAudit.issues.length === 0 ? (
                <p className="muted">Проблемных значений нет.</p>
              ) : (
                <>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr style={{ textAlign: 'left', opacity: 0.6, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                        <th style={{ padding: '4px' }}>Запись</th>
                        <th style={{ padding: '4px' }}>Значение</th>
                        <th style={{ padding: '4px' }}>Год</th>
                        <th style={{ padding: '4px' }}>Замечания</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vinAudit.issues.slice(0, 25).map((issue) => (
                        <tr key={issue.carId} style={{ borderTop: '1px solid var(--line)' }}>
                          <td style={{ padding: '4px' }}><a href={`#/car/${issue.carId}`}>{issue.registryNo}</a></td>
                          <td className="mono" style={{ padding: '4px' }}>{issue.vin}</td>
                          <td style={{ padding: '4px' }}>{issue.year}{issue.modelYear ? ` / ${issue.modelYear}` : ''}</td>
                          <td style={{ padding: '4px', opacity: 0.75 }}>{issue.warnings.join('; ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {vinAudit.issues.length > 25 ? (
                    <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>Показаны первые 25 из {vinAudit.issues.length}.</p>
                  ) : null}
                </>
              )}
            </>
          )}
        </div>
      </section>

      <section className="panel" style={{ marginBottom: 24 }}>
        <div className="panel-head">
          <h2>Очередь ручной разметки</h2>
          <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>{todo.length} машин с фото без номера</span>
        </div>
        <div className="panel-body">
          {todo.length === 0 ? (
            <p className="muted">Все машины с фото уже имеют номер.</p>
          ) : (
            <>
              <p style={{ fontSize: 13, marginBottom: 12 }}>
                Машины, у которых есть фотографии, но нет госномера. Откройте очередь разметки
                — по одной машине, с клавиатурным вводом и автопереходом.
              </p>
              <div className="button-row">
                <button className="btn btn--primary btn--sm" onClick={() => go('#/annotate')}>
                  Открыть очередь разметки
                </button>
                <button className="btn btn--ghost btn--sm" onClick={() => go('#/registry?photo=with')}>
                  В реестр (с фото)
                </button>
              </div>
              <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {todo.slice(0, 12).map((c) => (
                  <a key={c.id} href={`#/car/${c.id}`} style={{ fontSize: 11, padding: '2px 6px', border: '1px solid var(--line)', borderRadius: 3, textDecoration: 'none', color: 'inherit' }}>
                    {c.registry_no}
                  </a>
                ))}
                {todo.length > 12 ? <span style={{ fontSize: 11, opacity: 0.6 }}>+{todo.length - 12}</span> : null}
              </div>
            </>
          )}
        </div>
      </section>

      <section className="panel" style={{ marginBottom: 24 }}>
        <div className="panel-head">
          <h2>Повторно использованные фотографии</h2>
          <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>
            {reused ? `${reused.length} групп` : 'проверка…'}
          </span>
        </div>
        <div className="panel-body">
          {!reused ? (
            <p className="muted">Сравниваем перцептивные хэши фотографий…</p>
          ) : reused.length === 0 ? (
            <p className="muted">Одно и то же фото не прикреплено к разным машинам.</p>
          ) : (
            <>
              <p style={{ fontSize: 13, marginBottom: 10 }}>
                Один и тот же снимок (совпадает перцептивный хэш) стоит у нескольких машин.
                Обычно это ошибка импорта: фото попало в чужие карточки. Пары с таким фото
                исключены из очереди слияния, чтобы не объединить разные автомобили.
              </p>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ textAlign: 'left', opacity: 0.6, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    <th style={{ padding: '4px' }}>Фото</th>
                    <th style={{ padding: '4px' }}>Машин</th>
                    <th style={{ padding: '4px' }}>Записи</th>
                  </tr>
                </thead>
                <tbody>
                  {reused.map((group) => (
                    <tr key={group.hash} style={{ borderTop: '1px solid var(--line)' }}>
                      <td style={{ padding: '4px' }}>
                        {group.urls[0] ? <img src={photoSrc(group.urls[0])} alt="" style={{ width: 80, height: 56, objectFit: 'cover', borderRadius: 3 }} /> : '—'}
                      </td>
                      <td style={{ padding: '4px' }}>{group.count}</td>
                      <td style={{ padding: '4px' }}>
                        {group.cars.slice(0, 12).map((car, i) => (
                          <span key={car.id}>{i ? ', ' : ''}<a href={`#/car/${car.id}`}>{car.registry_no}</a></span>
                        ))}
                        {group.cars.length > 12 ? ` +${group.cars.length - 12}` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      </section>

      <section className="panel" style={{ marginBottom: 24 }}>
        <div className="panel-head">
          <h2>Дубликаты фотографий</h2>
          <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>
            {photoDups ? `внутри: ${photoDups.within.length}, по URL: ${photoDups.acrossUrl.length}, по хэшу: ${photoDups.acrossPhash.length}` : 'проверка…'}
          </span>
        </div>
        <div className="panel-body">
          {!photoDups ? (
            <p className="muted">Ищем дубликаты фотографий…</p>
          ) : (
            <>
              <p style={{ fontSize: 13, marginBottom: 10 }}>
                Точные совпадения URL и перцептивного хэша (pHash) внутри одной карточки и между разными карточками.
                Близкие по хэшу пары уже показаны в слиянии дублей.
              </p>
              {photoDups.within.length > 0 && (
                <>
                  <h3 style={{ fontSize: 12, textTransform: 'uppercase', opacity: 0.6, margin: '8px 0 4px' }}>Внутри одной карточки</h3>
                  <ul style={{ fontSize: 12, margin: '0 0 10px 16px' }}>
                    {photoDups.within.map((w) => (
                      <li key={w.carId}>
                        <a href={`#/car/${w.carId}`}>{w.registryNo}</a>:{' '}
                        {w.duplicates.map((d, i) => (
                          <span key={i}>{i ? ', ' : ''}{d.kind === 'url' ? 'повтор URL' : 'повтор хэша'} ×{d.count}</span>
                        ))}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {photoDups.acrossUrl.length > 0 && (
                <>
                  <h3 style={{ fontSize: 12, textTransform: 'uppercase', opacity: 0.6, margin: '8px 0 4px' }}>Один URL у разных машин</h3>
                  <ul style={{ fontSize: 12, margin: '0 0 10px 16px' }}>
                    {photoDups.acrossUrl.slice(0, 50).map((g, i) => (
                      <li key={i}>
                        <img src={photoSrc(g.url)} alt="" style={{ width: 48, height: 32, objectFit: 'cover', borderRadius: 2, verticalAlign: 'middle', marginRight: 6 }} />
                        {g.cars.map((c, j) => (
                          <span key={c.id}>{j ? ', ' : ''}<a href={`#/car/${c.id}`}>{c.registry_no}</a></span>
                        ))}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {photoDups.acrossPhash.length > 0 && (
                <>
                  <h3 style={{ fontSize: 12, textTransform: 'uppercase', opacity: 0.6, margin: '8px 0 4px' }}>Один хэш у разных машин</h3>
                  <ul style={{ fontSize: 12, margin: '0 0 10px 16px' }}>
                    {photoDups.acrossPhash.slice(0, 50).map((g, i) => (
                      <li key={i}>
                        <code style={{ fontSize: 10 }}>{g.hash}</code>:{' '}
                        {g.cars.map((c, j) => (
                          <span key={c.id}>{j ? ', ' : ''}<a href={`#/car/${c.id}`}>{c.registry_no}</a></span>
                        ))}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {photoDups.within.length === 0 && photoDups.acrossUrl.length === 0 && photoDups.acrossPhash.length === 0 && (
                <p className="muted">Дубликатов фотографий не найдено.</p>
              )}
            </>
          )}
        </div>
      </section>

      <section className="panel" style={{ marginBottom: 24 }}>
        <div className="panel-head">
          <h2>CV-дубликаты фотографий</h2>
          <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>
            {cvDups ? `фото: ${cvDups.total}, точных dHash: ${cvDups.exactDhash.length}, близких: ${cvDups.nearDhash.length}` : 'проверка…'}
          </span>
        </div>
        <div className="panel-body">
          {!cvDups ? (
            <p className="muted">Ищем CV-дубликаты…</p>
          ) : (
            <>
              <p style={{ fontSize: 13, marginBottom: 10 }}>
                Перцептивный dHash (Хэмминг), цветовой отпечаток и ORB-признаки. Близкие по dHash пары (≤ {cvDups.threshold} бит).
                Для расширения покрытия запустите <code>node server/cv-batch.mjs</code>.
              </p>
              {cvDups.exactDhash.length > 0 && (
                <>
                  <h3 style={{ fontSize: 12, textTransform: 'uppercase', opacity: 0.6, margin: '8px 0 4px' }}>Точное совпадение dHash</h3>
                  <ul style={{ fontSize: 12, margin: '0 0 10px 16px' }}>
                    {cvDups.exactDhash.slice(0, 50).map((g, i) => (
                      <li key={i}>
                        <code style={{ fontSize: 10 }}>{g.hash}</code>:{' '}
                        {g.cars.map((c, j) => (
                          <span key={c.id}>{j ? ', ' : ''}<a href={`#/car/${c.id}`}>{c.registry_no}</a></span>
                        ))}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {cvDups.colorGroups.length > 0 && (
                <>
                  <h3 style={{ fontSize: 12, textTransform: 'uppercase', opacity: 0.6, margin: '8px 0 4px' }}>Одинаковый цветовой отпечаток</h3>
                  <ul style={{ fontSize: 12, margin: '0 0 10px 16px' }}>
                    {cvDups.colorGroups.slice(0, 50).map((g, i) => (
                      <li key={i}>
                        <code style={{ fontSize: 10 }}>{g.hash}</code>:{' '}
                        {g.cars.map((c, j) => (
                          <span key={c.id}>{j ? ', ' : ''}<a href={`#/car/${c.id}`}>{c.registry_no}</a></span>
                        ))}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {cvDups.nearDhash.length > 0 && (
                <>
                  <h3 style={{ fontSize: 12, textTransform: 'uppercase', opacity: 0.6, margin: '8px 0 4px' }}>Близкие по dHash (≤ {cvDups.threshold} бит)</h3>
                  <ul style={{ fontSize: 12, margin: '0 0 10px 16px' }}>
                    {cvDups.nearDhash.slice(0, 100).map((g, i) => (
                      <li key={i}>
                        <span className="mono" style={{ fontSize: 10, opacity: 0.7 }}>dist {g.distance}</span>:{' '}
                        {g.cars.map((c, j) => (
                          <span key={c.id}>{j ? ', ' : ''}<a href={`#/car/${c.id}`}>{c.registry_no}</a></span>
                        ))}
                        {g.urls && g.urls[0] && (
                          <img src={photoSrc(g.urls[0])} alt="" style={{ width: 48, height: 32, objectFit: 'cover', borderRadius: 2, verticalAlign: 'middle', marginLeft: 6 }} />
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {cvDups.exactDhash.length === 0 && cvDups.colorGroups.length === 0 && cvDups.nearDhash.length === 0 && (
                <p className="muted">CV-дубликатов не найдено (или признаки не посчитаны).</p>
              )}
            </>
          )}
        </div>
      </section>

      <section className="panel" style={{ marginBottom: 24 }}>
        <div className="panel-head">
          <h2>Потеря данных при слиянии</h2>
          <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>
            {dataLoss ? `записей: ${dataLoss.length}` : 'проверка…'}
          </span>
        </div>
        <div className="panel-body">
          {!dataLoss ? (
            <p className="muted">Проверка потерь…</p>
          ) : dataLoss.length === 0 ? (
            <p className="muted">Потерь данных не обнаружено.</p>
          ) : (
            <ul style={{ fontSize: 12, margin: '0 0 10px 16px' }}>
              {dataLoss.map((d, i) => (
                <li key={i}>
                  <a href={`#/car/${d.registryNo}`}>{d.registryNo}</a> — не хватает: {d.missing.join(', ')} (источники: {d.sources.join(', ')})
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="panel" style={{ marginBottom: 24 }}>
        <div className="panel-head">
          <h2>Конфликты данных при слиянии</h2>
          <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>
            {conflicts ? `открытых: ${conflicts.length}` : 'проверка…'}
          </span>
        </div>
        <div className="panel-body">
          {!conflicts ? (
            <p className="muted">Загрузка конфликтов…</p>
          ) : conflicts.length === 0 ? (
            <p className="muted">Открытых конфликтов нет.</p>
          ) : (
            <ul style={{ fontSize: 12, margin: '0 0 10px 16px' }}>
              {conflicts.map((cf) => (
                <li key={cf.id} style={{ marginBottom: 6 }}>
                  <a href={`#/car/${cf.carId}`}>{cf.registryNo}</a>:{' '}
                  <b>{cf.field}</b> — было «{cf.keepValue}», у дубликата ({cf.dropRegistryNo}, {cf.dropSource}) «{cf.dropValue}».
                  <button
                    className="btn btn-ghost"
                    style={{ marginLeft: 8, fontSize: 11 }}
                    onClick={async () => {
                      await api.resolveConflict(cf.id, 'resolved');
                      setConflicts((prev) => (prev || []).filter((x) => x.id !== cf.id));
                    }}
                  >
                    Закрыть
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2>Слияние дублей</h2></div>
        <div className="panel-body">
          <p style={{ fontSize: 13, marginBottom: 12 }}>
            Автоматический поиск подозрительных совпадений (по госномеру, VIN, отпечатку).
            Откройте страницу слияния для ручного подтверждения.
          </p>
          <div className="button-row">
            <a className="btn btn--ghost btn--sm" href="#/merge">Открыть слияние</a>
          </div>
        </div>
      </section>
    </div>
  );
}
