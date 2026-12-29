import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';

type JobStatus = { running: boolean; startedAt: string | null; pid: number | null; log: string };

const empty: JobStatus = { running: false, startedAt: null, pid: null, log: '' };

export default function StatusPage() {
  const [colorRetrain, setColorRetrain] = useState<JobStatus>(empty);
  const [colorRecognize, setColorRecognize] = useState<JobStatus>(empty);
  const [bodyRetrain, setBodyRetrain] = useState<JobStatus>(empty);
  const [bodyRecognize, setBodyRecognize] = useState<JobStatus>(empty);
  const [seriesRetrain, setSeriesRetrain] = useState<JobStatus>(empty);
  const [seriesRecognize, setSeriesRecognize] = useState<JobStatus>(empty);
  const [photoAttrRun, setPhotoAttrRun] = useState<JobStatus>(empty);
  const [photoAttrRetrain, setPhotoAttrRetrain] = useState<JobStatus>(empty);
  const [plateRetrain, setPlateRetrain] = useState<JobStatus>(empty);
  const [plateRecognizeRun, setPlateRecognizeRun] = useState<JobStatus>(empty);
  const [junkRecognize, setJunkRecognize] = useState<JobStatus>(empty);
  const [junkTrain, setJunkTrain] = useState<any>(null);
  const [integrity, setIntegrity] = useState<{ ok: boolean; result: string; counts: { cars: number; photos: number } } | null>(null);
  const [notifEnabled, setNotifEnabled] = useState(false);
  const prevRunning = useRef<Record<string, boolean>>({});

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      const cur: Record<string, boolean> = {};
      const upd = (name: string, setter: (v: JobStatus) => void, s: any) => {
        const st = { running: !!s.running, startedAt: s.startedAt ?? null, pid: s.pid ?? null, log: s.log ?? '' };
        if (alive) setter(st);
        cur[name] = st.running;
      };
      try { upd('colorRetrain', setColorRetrain, await api.colorRetrainStatus()); } catch {}
      try { upd('colorRecognize', setColorRecognize, await api.colorRecognizeStatus()); } catch {}
      try { upd('bodyRetrain', setBodyRetrain, await api.bodyRetrainStatus()); } catch {}
      try { upd('bodyRecognize', setBodyRecognize, await api.bodyRecognizeStatus()); } catch {}
      try { upd('seriesRetrain', setSeriesRetrain, await api.seriesRetrainStatus()); } catch {}
      try { upd('seriesRecognize', setSeriesRecognize, await api.seriesRecognizeStatus()); } catch {}
      try { upd('photoAttrRun', setPhotoAttrRun, await api.photoAttrStatus()); } catch {}
      try { upd('photoAttrRetrain', setPhotoAttrRetrain, await api.photoAttrRetrainStatus()); } catch {}
      try { upd('plateRetrain', setPlateRetrain, await api.plateRetrainStatus()); } catch {}
      try { upd('plateRecognizeRun', setPlateRecognizeRun, await api.plateRecognizeRunStatus()); } catch {}
      try { upd('junkRecognize', setJunkRecognize, await api.junkRecognizeStatus()); } catch {}
      try { const s = await api.junkTrainStatus(); if (alive) setJunkTrain(s); cur.junkTrain = !!s.running; } catch {}
      try { const s = await api.dbIntegrity(); if (alive) setIntegrity(s); } catch {}
      // Уведомления о завершении задач.
      if (notifEnabled && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        for (const k of Object.keys(cur)) {
          if (prevRunning.current[k] && !cur[k]) {
            new Notification('Распознавание завершено', { body: k });
          }
        }
      }
      prevRunning.current = cur;
    };
    poll();
    const t = setInterval(poll, 2000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const jobs: { name: string; status: JobStatus }[] = [
    { name: 'Цвет: переобучение', status: colorRetrain },
    { name: 'Цвет: распознавание', status: colorRecognize },
    { name: 'Кузов: переобучение', status: bodyRetrain },
    { name: 'Кузов: распознавание', status: bodyRecognize },
    { name: 'Серии: переобучение', status: seriesRetrain },
    { name: 'Серии: распознавание', status: seriesRecognize },
    { name: 'Ракурсы: распознавание', status: photoAttrRun },
    { name: 'Ракурсы: переобучение', status: photoAttrRetrain },
    { name: 'Номера: переобучение', status: plateRetrain },
    { name: 'Номера: распознавание', status: plateRecognizeRun },
    { name: 'Спорные фото: распознавание', status: junkRecognize },
  ];

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Статус</div>
        <h1>Процессы распознавания</h1>
        <p>Единая страница: что сейчас работает и последние строки лога.</p>
        <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <a className="btn btn--sm" href={api.exportWeakUrl('csv')} target="_blank" rel="noreferrer">Экспорт слабых (CSV)</a>
          <a className="btn btn--sm" href={api.exportWeakUrl('json')} target="_blank" rel="noreferrer">Экспорт слабых (JSON)</a>
          <button className="btn btn--sm" onClick={async () => {
            if (typeof Notification === 'undefined') return;
            const p = await Notification.requestPermission();
            setNotifEnabled(p === 'granted');
          }}>
            {notifEnabled ? 'Уведомления включены' : 'Включить уведомления'}
          </button>
        </div>
      </div>

      {jobs.map((j) => (
        <div key={j.name} className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head">
            <h3>{j.name}</h3>
            <span className="mono" style={{ fontSize: 11, opacity: 0.7 }}>
              {j.status.running ? 'идёт' : 'не запущено'}
              {j.status.startedAt ? ` · ${j.status.startedAt.slice(0, 19).replace('T', ' ')}` : ''}
            </span>
          </div>
          <div className="panel-body">
            <pre className="mono" style={{ fontSize: 11, whiteSpace: 'pre-wrap', maxHeight: 160, overflow: 'auto' }}>
              {j.status.log || (j.status.running ? 'Запуск…' : 'Нет данных.')}
            </pre>
          </div>
        </div>
      ))}

      {integrity ? (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head">
            <h3>Целостность базы данных</h3>
            <span className="mono" style={{ fontSize: 11, opacity: 0.7 }}>
              {integrity.ok ? 'ok' : integrity.result}
            </span>
          </div>
          <div className="panel-body">
            <div className="mono" style={{ fontSize: 12 }}>
              PRAGMA integrity_check: {integrity.result}
            </div>
            <div className="mono" style={{ fontSize: 12, marginTop: 4 }}>
              Машин: {integrity.counts.cars} · Фото: {integrity.counts.photos}
            </div>
          </div>
        </div>
      ) : null}

      {junkTrain ? (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head">
            <h3>Спорные фото: обучение и сканирование</h3>
            <span className="mono" style={{ fontSize: 11, opacity: 0.7 }}>
              {junkTrain.running ? 'идёт' : 'не запущено'}
            </span>
          </div>
          <div className="panel-body">
            <pre className="mono" style={{ fontSize: 11, whiteSpace: 'pre-wrap', maxHeight: 160, overflow: 'auto' }}>
              {junkTrain.log || (junkTrain.running ? 'Запуск…' : 'Нет данных.')}
            </pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}