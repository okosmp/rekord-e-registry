import { useCallback, useEffect, useState } from 'react';
import type { Bootstrap, Car } from './types';
import { api } from './lib/api';
import { go, parseRoute, useRoute } from './lib/router';
import Header from './components/Header';
import Registry from './components/Registry';
import CarPage from './components/CarPage';
import CarForm from './components/CarForm';
import Models from './components/Models';
import SyncPage from './components/SyncPage';
import About from './components/About';
import MergePage from './components/MergePage';
import QualityPage from './components/QualityPage';
import AnnotatePage from './components/AnnotatePage';
import StatsPage from './components/StatsPage';
import MapPage from './components/MapPage';
import TimelinePage from './components/TimelinePage';
import UncertainPlatesPage from './components/UncertainPlatesPage';
import ColorReviewPage from './components/ColorReviewPage';
import BodyReviewPage from './components/BodyReviewPage';
import SeriesReviewPage from './components/SeriesReviewPage';
import DisputedPhotosPage from './components/DisputedPhotosPage';
import PhotoAnglesPage from './components/PhotoAnglesPage';
import StatusPage from './components/StatusPage';
import RepairLogPage from './components/RepairLogPage';
import RepairQueuePage from './components/RepairQueuePage';
import SuspiciousPhotosPage from './components/SuspiciousPhotosPage';

type ToastState = { msg: string; tone: 'ok' | 'error' } | null;

export default function App() {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [error, setError] = useState('');
  const [toastState, setToastState] = useState<ToastState>(null);
  /** undefined — форма закрыта, null — создание новой записи, Car — редактирование */
  const [editing, setEditing] = useState<Car | null | undefined>(undefined);

  const route = useRoute();
  const parsed = parseRoute(route);

  // Восстановление фильтров реестра при возврате с карточки машины.
  useEffect(() => {
    if (parsed.name !== 'registry' || parsed.query) return;
    try {
      const saved = window.sessionStorage.getItem('registryQuery');
      if (saved) go(`#/registry?${saved}`);
    } catch {
      /* sessionStorage недоступен */
    }
  }, [route]);

  const load = useCallback(async () => {
    try {
      const bootstrap = await api.bootstrap();
      setData(bootstrap);
      setError('');
    } catch (e: any) {
      setError(e.message || 'Не удалось загрузить реестр');
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [route]);

  const toast = useCallback((msg: string, tone: 'ok' | 'error' = 'ok') => {
    setToastState({ msg, tone });
  }, []);

  useEffect(() => {
    if (!toastState) return;
    const timer = setTimeout(() => setToastState(null), 4500);
    return () => clearTimeout(timer);
  }, [toastState]);

  if (!data) {
    return (
      <>
        <Header route={parsed.name} total={0} onAdd={() => setEditing(null)} />
        <div className="wrap" style={{ padding: '80px 0' }}>
          {error ? (
            <div className="empty-state">
              <h3>Реестр недоступен</h3>
              <p>{error}</p>
              <button className="btn" onClick={load}>Повторить запрос</button>
            </div>
          ) : (
            <p className="mono muted" style={{ fontSize: 12, letterSpacing: '0.1em' }}>
              ЗАГРУЗКА РЕЕСТРА…
            </p>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <Header route={parsed.name} total={data.stats.total} onAdd={() => setEditing(null)} />

      {error ? (
        <div className="wrap" style={{ paddingTop: 16 }}>
          <div className="form-error">Не удалось обновить данные: {error}</div>
        </div>
      ) : null}

      <main>
        {parsed.name === 'registry' ? (
          <Registry
            cars={data.cars}
            stats={data.stats}
            facets={data.facets}
            reference={data.reference}
            initialQuery={parsed.query}
            onAdd={() => setEditing(null)}
            reload={load}
            toast={toast}
          />
        ) : null}

        {parsed.name === 'car' && parsed.id ? (
          <CarPage
            id={parsed.id}
            cars={data.cars}
            onEdit={(car) => setEditing(car)}
            onDeleted={load}
            toast={toast}
          />
        ) : null}

        {parsed.name === 'models' ? (
          <Models reference={data.reference} stats={data.stats} facets={data.facets} />
        ) : null}

        {parsed.name === 'sync' ? (
          <SyncPage
            sources={data.syncSources}
            inbox={data.inbox}
            stats={data.stats}
            toast={toast}
            reload={load}
          />
        ) : null}

        {parsed.name === 'about' ? <About /> : null}
        {parsed.name === 'merge' ? (
          <MergePage toast={toast} reload={load} />
        ) : null}

        {parsed.name === 'quality' ? (
          <QualityPage cars={data.cars} toast={toast} reload={load} />
        ) : null}

        {parsed.name === 'annotate' ? (
          <AnnotatePage cars={data.cars} toast={toast} reload={load} />
        ) : null}

        {parsed.name === 'stats' ? (
          <StatsPage stats={data.stats} />
        ) : null}

        {parsed.name === 'map' ? (
          <MapPage cars={data.cars} />
        ) : null}

        {parsed.name === 'timeline' ? (
          <TimelinePage cars={data.cars} />
        ) : null}

        {parsed.name === 'plates' ? (
          <UncertainPlatesPage cars={data.cars} toast={toast} reload={load} />
        ) : null}

        {parsed.name === 'color-review' ? (
          <ColorReviewPage cars={data.cars} toast={toast} reload={load} />
        ) : null}

        {parsed.name === 'body-review' ? (
          <BodyReviewPage cars={data.cars} toast={toast} reload={load} />
        ) : null}

        {parsed.name === 'series-review' ? (
          <SeriesReviewPage cars={data.cars} toast={toast} reload={load} />
        ) : null}

        {parsed.name === 'disputed' ? (
          <DisputedPhotosPage toast={toast} reload={load} />
        ) : null}

        {parsed.name === 'photo-angles' ? (
          <PhotoAnglesPage cars={data.cars} toast={toast} reload={load} />
        ) : null}

        {parsed.name === 'status' ? (
          <StatusPage />
        ) : null}

        {parsed.name === 'repair-log' ? (
          <RepairLogPage />
        ) : null}

        {parsed.name === 'repair-queue' ? (
          <RepairQueuePage />
        ) : null}

        {parsed.name === 'suspicious-photos' ? (
          <SuspiciousPhotosPage cars={data.cars} toast={toast} reload={load} />
        ) : null}
      </main>

      <footer className="site-footer">
        <div className="wrap footer-inner">
          <div className="mono">
            REKORD E REGISTRY · {data.stats.total} записей · {data.stats.photos} фото ·
            {' '}последнее обновление {data.stats.lastUpdated ? data.stats.lastUpdated.slice(0, 10) : '—'}
          </div>
          <div className="footer-links">
            <a href="#/">Реестр</a>
            <a href="#/models">Модели</a>
            <a href="#/map">Места</a>
            <a href="#/timeline">Лента</a>
            <a href="#/stats">Статистика</a>
            <a href="#/quality">Качество</a>
            <a href="#/annotate">Разметка</a>
            <a href="#/plates">Неуверенные номера</a>
            <a href="#/color-review">Проверка цвета</a>
            <a href="#/body-review">Проверка кузова</a>
            <a href="#/series-review">Проверка E1/E2</a>
            <a href="#/disputed">Спорные фото</a>
            <a href="#/status">Статус распознавания</a>
            <a href="#/repair-log">Починка реестра</a>
            <a href="#/repair-queue">Ручная проверка фото</a>
            <a href="#/suspicious-photos">Подозрительные фото</a>
            <a href="#/sync">Обновление</a>
            <a href="#/merge">Слияние</a>
            <a href="#/about">О проекте</a>
            <a href="/api/export?format=csv" download>CSV</a>
          </div>
        </div>
      </footer>

      {editing !== undefined ? (
        <CarForm
          car={editing}
          reference={data.reference}
          onClose={() => setEditing(undefined)}
          onSaved={load}
          toast={toast}
        />
      ) : null}

      {toastState ? (
        <div className={`toast ${toastState.tone === 'error' ? 'toast--error' : ''}`}>
          <span>{toastState.msg}</span>
          <button onClick={() => setToastState(null)} aria-label="Закрыть">✕</button>
        </div>
      ) : null}
    </>
  );
}
