import { useState } from 'react';
import { go } from '../lib/router';

export default function Header({
  route,
  total,
  onAdd,
}: {
  route: string;
  total: number;
  onAdd: () => void;
}) {
  const links = [
    { id: 'registry', href: '#/', label: 'Реестр' },
    { id: 'models', href: '#/models', label: 'Модели' },
    { id: 'sync', href: '#/sync', label: 'Обновление' },
    { id: 'quality', href: '#/quality', label: 'Качество' },
    { id: 'disputed', href: '#/disputed', label: 'Спорные фото' },
    { id: 'photo-review', href: '#/photo-review', label: 'Проверка фото' },
    { id: 'photo-angles', href: '#/photo-angles', label: 'Ракурсы и типы' },
    { id: 'annotate', href: '#/annotate', label: 'Разметка' },
    { id: 'stats', href: '#/stats', label: 'Статистика' },
    { id: 'map', href: '#/map', label: 'Места' },
    { id: 'timeline', href: '#/timeline', label: 'Лента' },
    { id: 'merge', href: '#/merge', label: 'Слияние' },
    { id: 'about', href: '#/about', label: 'О реестре' },
  ];
  const [q, setQ] = useState('');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const term = q.trim();
    if (!term) {
      go('#/');
      return;
    }
    go(`#/registry?q=${encodeURIComponent(term)}`);
  };

  return (
    <header className="site-header">
      <div className="wrap header-inner">
        <a className="brand" href="#/">
          <span className="brand-mark">
            Rekord<span>·</span>E
          </span>
          <span className="brand-sub">реестр</span>
        </a>
        <nav className="nav">
          {links.map((l) => (
            <a key={l.id} href={l.href} className={route === l.id ? 'active' : ''}>
              {l.label}
            </a>
          ))}
        </nav>
        <form className="header-search" onSubmit={submit} role="search">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Поиск по реестру…"
            aria-label="Поиск по реестру"
          />
        </form>
        <div className="header-right">
          <span className="header-count">
            {total} {total === 1 ? 'запись' : total < 5 ? 'записи' : 'записей'} в базе
          </span>
          <button className="btn btn--primary" onClick={onAdd}>
            + Добавить машину
          </button>
        </div>
      </div>
    </header>
  );
}