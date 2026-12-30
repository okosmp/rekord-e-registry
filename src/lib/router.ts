import { useEffect, useState } from 'react';

export function useRoute(): string {
  const [hash, setHash] = useState(() => window.location.hash || '#/');
  useEffect(() => {
    const onChange = () => setHash(window.location.hash || '#/');
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return hash;
}

export function go(path: string) {
  if (window.location.hash === path) return;
  window.location.hash = path;
  window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
}

export function parseRoute(hash: string): { name: string; id?: string; query: string } {
  const clean = hash.replace(/^#\/?/, '');
  const [pathPart, queryPart] = clean.split('?');
  const q = queryPart || '';
  if (!pathPart) return { name: 'registry', query: q };
  const [head, id] = pathPart.split('/');
  if (head === 'car' && id) return { name: 'car', id, query: q };
  if (head === 'repair-log' || head === 'repair-queue' || head === 'suspicious-photos') return { name: 'photo-review', query: q };
  if (['models', 'sync', 'about', 'merge', 'quality', 'annotate', 'stats', 'map', 'timeline', 'plates', 'color-review', 'body-review', 'series-review', 'disputed', 'photo-angles', 'status', 'photo-review'].includes(head)) return { name: head, query: q };
  return { name: 'registry', query: q };
}