import { useEffect, useMemo, useState } from 'react';
import type { Car, Reference } from '../types';
import { api } from '../lib/api';

interface PhotoDraft {
  id?: number;
  url: string;
  year: string;
  caption: string;
}

interface FormState {
  year: string;
  series: string;
  body: string;
  doors: string;
  build_date: string;
  engine_code: string;
  engine_label: string;
  displacement: string;
  power: string;
  fuel: string;
  transmission: string;
  drivetrain: string;
  color_name: string;
  color_hex: string;
  color_simple: string;
  country: string;
  city: string;
  city_source: string;
  price: string;
  currency: string;
  mileage: string;
  status: string;
  source: string;
  source_url: string;
  vin: string;
  plate: string;
  owner: string;
  notes: string;
  features: string;
  demo: boolean;
}

const blank = (): FormState => ({
  year: '1980', series: 'E1', body: 'sedan4', doors: '4', build_date: '',
  engine_code: '', engine_label: '', displacement: '', power: '', fuel: 'petrol',
  transmission: '4MT', drivetrain: 'RWD', color_name: '', color_hex: '#b9bcc0', color_simple: '',
  country: '', city: '', city_source: 'manual', price: '', currency: 'EUR', mileage: '',
  status: 'unknown', source: 'manual', source_url: '', vin: '', plate: '', owner: '',
  notes: '', features: '', demo: false,
});

function fromCar(car: Car): FormState {
  return {
    year: String(car.year),
    series: car.series,
    body: car.body,
    doors: car.doors ? String(car.doors) : '',
    build_date: car.build_date || '',
    engine_code: car.engine_code || '',
    engine_label: car.engine_label || '',
    displacement: car.displacement ? String(car.displacement) : '',
    power: car.power ? String(car.power) : '',
    fuel: car.fuel || 'petrol',
    transmission: car.transmission || '',
    drivetrain: car.drivetrain || 'RWD',
    color_name: car.color_name || '',
    color_hex: car.color_hex || '#b9bcc0',
    color_simple: car.color_simple || '',
    country: car.country || '',
    city: car.city || '',
    city_source: car.city_source || 'manual',
    price: car.price === null ? '' : String(car.price),
    currency: car.currency || 'EUR',
    mileage: car.mileage === null ? '' : String(car.mileage),
    status: car.status || 'unknown',
    source: car.source || 'manual',
    source_url: car.source_url || '',
    vin: car.vin || '',
    plate: car.plate || '',
    owner: car.owner || '',
    notes: car.notes || '',
    features: (car.features || []).join('; '),
    demo: !!car.demo,
  };
}

export default function CarForm({
  car,
  reference,
  onClose,
  onSaved,
  toast,
}: {
  car: Car | null;
  reference: Reference;
  onClose: () => void;
  onSaved: () => void;
  toast: (msg: string, tone?: 'ok' | 'error') => void;
}) {
  const [form, setForm] = useState<FormState>(() => (car ? fromCar(car) : blank()));
  const [photos, setPhotos] = useState<PhotoDraft[]>(
    (car?.photos || []).map((p) => ({
      id: p.id, url: p.url, year: p.year ? String(p.year) : '', caption: p.caption || '',
    })),
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [duplicates, setDuplicates] = useState<any[]>([]);
  const [plateHint, setPlateHint] = useState<{ valid: boolean; country: string | null; display: string; region: string | null } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const set = (patch: Partial<FormState>) => setForm((prev) => ({ ...prev, ...patch }));

  useEffect(() => {
    const v = form.plate.trim();
    if (v.length < 5) { setPlateHint(null); return; }
    const t = setTimeout(async () => {
      try {
        const r = await api.validatePlate(v, form.country);
        setPlateHint({ valid: r.valid, country: r.country, display: r.display, region: r.region });
        if (r.region) {
          setForm((prev) => (prev.city.trim() ? prev : { ...prev, city: r.region as string, city_source: 'plate' }));
        }
      } catch {
        setPlateHint(null);
      }
    }, 400);
    return () => clearTimeout(t);
  }, [form.plate, form.country]);

  const engineOptions = useMemo(
    () => reference.engines.filter((e) => e.series.includes(form.series)),
    [reference.engines, form.series],
  );

  const pickEngine = (code: string) => {
    const eng = reference.engines.find((e) => e.code === code);
    if (!eng) {
      set({ engine_code: code });
      return;
    }
    set({
      engine_code: eng.code,
      engine_label: eng.label,
      displacement: String(eng.cc),
      power: String(eng.ps),
      fuel: eng.fuel,
    });
  };

  const pickColor = (name: string) => {
    const c = reference.colors.find((x) => x.name === name);
    set({ color_name: name, color_hex: c?.hex || form.color_hex });
  };

  const pickBody = (body: string) => {
    const doors = body === 'sedan2' ? '2' : body === 'caravan3' ? '3' : body === 'caravan5' ? '5' : '4';
    set({ body, doors });
  };

  const submit = async (force = false) => {
    setError('');
    setDuplicates([]);
    const year = Number(form.year);
    if (!Number.isInteger(year) || year < 1977 || year > 1987) {
      setError('Год выпуска должен быть в диапазоне 1977–1987.');
      return;
    }
    if (!form.body) {
      setError('Выберите тип кузова.');
      return;
    }
          const payload: Record<string, unknown> = {
      ...form,
      year,
      doors: form.doors ? Number(form.doors) : null,
      displacement: form.displacement ? Number(form.displacement) : null,
      power: form.power ? Number(form.power) : null,
      price: form.price === '' ? null : Number(form.price),
      mileage: form.mileage === '' ? null : Number(form.mileage),
      build_date: form.build_date || null,
      features: form.features.split(/[;,]/).map((s) => s.trim()).filter(Boolean),
      force,
    };
    setBusy(true);
    try {
      let saved: Car;
      if (car) {
        const res = await api.updateCar(car.id, payload);
        saved = res.car;
      } else {
        const res = await api.createCar(payload);
        if (res.duplicate) {
          setDuplicates(res.existing || []);
          setBusy(false);
          return;
        }
        saved = res.car as Car;
      }
      const fresh = photos.filter((p) => !p.id && p.url.trim());
      for (const p of fresh) {
        await api.addPhoto(saved.id, {
          url: p.url.trim(),
          year: p.year ? Number(p.year) : null,
          caption: p.caption || null,
        });
      }
      toast(car ? `Запись ${saved.registry_no} обновлена` : `Создана запись ${saved.registry_no}`);
      onSaved();
      onClose();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const removeCar = async () => {
    if (!car) return;
    if (!window.confirm(`Удалить ${car.registry_no} из реестра?`)) return;
    try {
      await api.deleteCar(car.id);
      toast(`Запись ${car.registry_no} удалена`);
      onSaved();
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  const removePhoto = async (photo: PhotoDraft) => {
    if (photo.id) {
      try {
        await api.deletePhoto(photo.id);
      } catch (e: any) {
        toast(e.message, 'error');
        return;
      }
    }
    setPhotos((prev) => prev.filter((p) => p !== photo));
  };

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="drawer" role="dialog" aria-modal="true">
        <div className="drawer-head">
          <div>
            <h2>{car ? 'Редактирование записи' : 'Новый экземпляр'}</h2>
            <p>{car ? car.registry_no : 'Запись получит номер автоматически'}</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Закрыть">✕</button>
        </div>

        <div className="drawer-body">
          {error ? <div className="form-error">{error}</div> : null}
          {duplicates.length ? (
            <div className="form-error" style={{ background: '#fff8e6', borderColor: '#e0b040', color: '#5a4500' }}>
              <b>Похоже, такая машина уже есть в реестре:</b>
              <ul style={{ margin: '6px 0 0 18px' }}>
                {duplicates.map((d) => (
                  <li key={d.id}>
                    <b>{d.registry_no}</b> — {d.year} · {d.series} · {d.body}
                    {d.engine_label ? ` · ${d.engine_label}` : ''}
                    {d.city || d.country ? ` · ${[d.city, d.country].filter(Boolean).join(', ')}` : ''}
                    {d.plate ? ` · ГРЗ ${d.plate}` : ''}
                    {d.vin ? ` · VIN ${d.vin}` : ''}
                  </li>
                ))}
              </ul>
              <div style={{ marginTop: 8 }}>
                Проверьте существующую запись. Если это действительно другая машина — нажмите «Создать всё равно».
              </div>
            </div>
          ) : null}

          <div className="form-section">
            <h3>Основное</h3>
            <div className="form-grid">
              <div className="field">
                <label>Год выпуска *</label>
                <input
                  type="number" min={1977} max={1987} value={form.year}
                  onChange={(e) => {
                    const y = e.target.value;
                    set({ year: y, series: Number(y) >= 1983 ? 'E2' : Number(y) <= 1982 ? 'E1' : form.series });
                  }}
                />
              </div>
              <div className="field">
                <label>Серия *</label>
                <select value={form.series} onChange={(e) => set({ series: e.target.value })}>
                  <option value="E1">E1 (1977–1982)</option>
                  <option value="E2">E2 (1982–1986)</option>
                </select>
              </div>
              <div className="field">
                <label>Кузов *</label>
                <select value={form.body} onChange={(e) => pickBody(e.target.value)}>
                  {reference.bodies.map((b) => (
                    <option key={b.key} value={b.key}>{b.label}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Двери</label>
                <input type="number" min={2} max={5} value={form.doors} onChange={(e) => set({ doors: e.target.value })} />
              </div>
              <div className="field">
                <label>Дата выпуска</label>
                <input type="text" placeholder="1980-04" value={form.build_date} onChange={(e) => set({ build_date: e.target.value })} />
              </div>
              <div className="field">
                <label>VIN / номер кузова</label>
                <input type="text" value={form.vin} onChange={(e) => set({ vin: e.target.value })} />
              </div>
              <div className="field">
                <label>Гос. номер (ГРЗ)</label>
                <input type="text" value={form.plate} onChange={(e) => set({ plate: e.target.value })} placeholder="А 158 НМ 22" />
                {form.plate.trim() && !/^[А-ЯA-Z0-9\s\-]{3,}$/u.test(form.plate.trim()) ? (
                  <span className="form-hint" style={{ color: '#a05a00' }}>Формат номера выглядит необычно — проверьте ввод (буквы/цифры как на фото)</span>
                ) : (
                  <span className="form-hint">Записывайте «как на фото», без нормализации</span>
                )}
                {plateHint && form.plate.trim().length >= 5 ? (
                  <span className="form-hint" style={{ color: plateHint.valid ? '#2a7a3a' : '#a05a00', display: 'block', marginTop: 4 }}>
                    {plateHint.valid
                      ? `Распознан формат: ${plateHint.country || '?'} — ${plateHint.display}`
                      : `Формат не распознан как номер СНГ/РФ (канонический вид: ${plateHint.display})`}
                    {plateHint.region ? (
                      <span style={{ display: 'block', marginTop: 2, color: '#2a7a3a' }}>
                        Регион по номеру: {plateHint.region} (заполнится автоматически, если город пуст)
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          <div className="form-section">
            <h3>Двигатель и трансмиссия</h3>
            <div className="form-grid">
              <div className="field">
                <label>Мотор</label>
                <select value={form.engine_code} onChange={(e) => pickEngine(e.target.value)}>
                  <option value="">не указан</option>
                  {engineOptions.map((e) => (
                    <option key={e.code} value={e.code}>{e.label} — {e.ps} л.с. ({e.years})</option>
                  ))}
                </select>
                <span className="form-hint">Выбор мотора заполнит объём, мощность и топливо</span>
              </div>
              <div className="field">
                <label>Обозначение</label>
                <input type="text" value={form.engine_label} onChange={(e) => set({ engine_label: e.target.value })} placeholder="2.0 E" />
              </div>
              <div className="field">
                <label>Объём, см³</label>
                <input type="number" value={form.displacement} onChange={(e) => set({ displacement: e.target.value })} />
              </div>
              <div className="field">
                <label>Мощность, л.с.</label>
                <input type="number" value={form.power} onChange={(e) => set({ power: e.target.value })} />
              </div>
              <div className="field">
                <label>Топливо</label>
                <select value={form.fuel} onChange={(e) => set({ fuel: e.target.value })}>
                  <option value="petrol">бензин</option>
                  <option value="diesel">дизель</option>
                </select>
              </div>
              <div className="field">
                <label>КПП</label>
                <select value={form.transmission} onChange={(e) => set({ transmission: e.target.value })}>
                  <option value="">не указана</option>
                  {reference.transmissions.map((t) => (
                    <option key={t.key} value={t.key}>{t.label}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Привод</label>
                <input type="text" value={form.drivetrain} onChange={(e) => set({ drivetrain: e.target.value })} />
              </div>
            </div>
          </div>

          <div className="form-section">
            <h3>Цвет</h3>
            <div className="form-grid">
              <div className="field">
                <label>Заводской цвет</label>
                <select value={form.color_name} onChange={(e) => pickColor(e.target.value)}>
                  <option value="">не указан</option>
                  {reference.colors.map((c) => (
                    <option key={c.name} value={c.name}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Оттенок</label>
                <div className="color-input-row">
                  <input type="color" value={form.color_hex} onChange={(e) => set({ color_hex: e.target.value })} />
                  <input type="text" value={form.color_hex} onChange={(e) => set({ color_hex: e.target.value })} />
                </div>
              </div>
              <div className="field span-2">
                <label>Цвет</label>
                <input type="text" value={form.color_simple} onChange={(e) => set({ color_simple: e.target.value })} placeholder="красный, жёлтый, синий…" />
                <span className="form-hint">Простое название для поиска и фильтрации (не заводское обозначение)</span>
              </div>
            </div>
          </div>

          <div className="form-section">
            <h3>Учёт</h3>
            <div className="form-grid">
              <div className="field">
                <label>Цена</label>
                <input type="number" value={form.price} onChange={(e) => set({ price: e.target.value })} placeholder="пусто — не указана" />
              </div>
              <div className="field">
                <label>Валюта</label>
                <select value={form.currency} onChange={(e) => set({ currency: e.target.value })}>
                  <option value="">—</option>
                  <option value="EUR">EUR</option>
                  <option value="USD">USD</option>
                  <option value="RUB">RUB</option>
                </select>
              </div>
              <div className="field">
                <label>Пробег, км</label>
                <input type="number" value={form.mileage} onChange={(e) => set({ mileage: e.target.value })} />
              </div>
              <div className="field">
                <label>Состояние</label>
                <select value={form.status} onChange={(e) => set({ status: e.target.value })}>
                  {reference.statuses.map((s) => (
                    <option key={s.key} value={s.key}>{s.label}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Город</label>
                <input type="text" value={form.city} onChange={(e) => set({ city: e.target.value })} />
              </div>
              <div className="field">
                <label>Страна</label>
                <input type="text" value={form.country} onChange={(e) => set({ country: e.target.value })} />
              </div>
              <div className="field">
                <label>Источник</label>
                <select value={form.source} onChange={(e) => set({ source: e.target.value })}>
                  {reference.sources.map((s) => (
                    <option key={s.key} value={s.key}>{s.label}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Ссылка на объявление</label>
                <input type="url" value={form.source_url} onChange={(e) => set({ source_url: e.target.value })} placeholder="https://…" />
              </div>
              <div className="field span-2">
                <label>Владелец / коллекция</label>
                <input type="text" value={form.owner} onChange={(e) => set({ owner: e.target.value })} />
              </div>
            </div>
          </div>

          <div className="form-section">
            <h3>Описание</h3>
            <div className="form-grid">
              <div className="field span-2">
                <label>Примечания</label>
                <textarea
                  rows={4} value={form.notes} onChange={(e) => set({ notes: e.target.value })}
                  placeholder="История машины, состояние, особенности…"
                />
              </div>
              <div className="field span-2">
                <label>Опции (через точку с запятой)</label>
                <input type="text" value={form.features} onChange={(e) => set({ features: e.target.value })} placeholder="оригинальная краска; 2 владельца; ГБО" />
              </div>
              <div className="span-2">
                <label className="checkline">
                  <input type="checkbox" checked={form.demo} onChange={(e) => set({ demo: e.target.checked })} />
                  демонстрационная запись (пример структуры, не подтверждённый факт)
                </label>
              </div>
            </div>
          </div>

          <div className="form-section">
            <h3>Фотографии разных лет</h3>
            <div className="photo-editor">
              {photos.map((p, i) => (
                <div className="photo-editor-row" key={p.id ?? `new-${i}`}>
                  <input
                    type="url" value={p.url} placeholder="URL фотографии"
                    onChange={(e) => setPhotos((prev) => prev.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))}
                  />
                  <input
                    type="number" value={p.year} placeholder="год"
                    onChange={(e) => setPhotos((prev) => prev.map((x, j) => (j === i ? { ...x, year: e.target.value } : x)))}
                  />
                  <input
                    className="pe-caption" type="text" value={p.caption} placeholder="подпись"
                    onChange={(e) => setPhotos((prev) => prev.map((x, j) => (j === i ? { ...x, caption: e.target.value } : x)))}
                  />
                  <button className="icon-btn" onClick={() => removePhoto(p)} title="Удалить фото">✕</button>
                </div>
              ))}
              <div>
                <button
                  className="btn btn--sm btn--ghost"
                  onClick={() => setPhotos((prev) => [...prev, { url: '', year: '', caption: '' }])}
                >
                  + Добавить фото
                </button>
              </div>
              <span className="form-hint">
                Укажите год снимка — так галерея покажет историю машины по годам. Новые файлы сохранятся при записи.
              </span>
            </div>
          </div>
        </div>

        <div className="drawer-foot">
          {car ? <button className="btn btn--danger btn--sm" onClick={removeCar}>Удалить</button> : null}
          <span className="spacer" />
          <button className="btn btn--ghost" onClick={onClose}>Отмена</button>
          {duplicates.length ? (
            <button className="btn btn--danger btn--sm" onClick={() => submit(true)} disabled={busy}>
              {busy ? 'Создание…' : 'Создать всё равно'}
            </button>
          ) : null}
          <button className="btn btn--primary" onClick={() => submit()} disabled={busy}>
            {busy ? 'Сохранение…' : car ? 'Сохранить изменения' : 'Добавить в реестр'}
          </button>
        </div>
      </div>
    </div>
  );
}
