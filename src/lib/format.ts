import type { Car } from '../types';

export const BODY_LABELS: Record<string, string> = {
  sedan2: 'Седан 2-дв.',
  sedan4: 'Седан 4-дв.',
  caravan3: 'Caravan 3-дв.',
  caravan5: 'Caravan 5-дв.',
};

export const BODY_SHORT: Record<string, string> = {
  sedan2: '2-дв. седан',
  sedan4: '4-дв. седан',
  caravan3: '3-дв. универсал',
  caravan5: '5-дв. универсал',
};

export const STATUS_LABELS: Record<string, string> = {
  for_sale: 'Продаётся',
  sold: 'Продана',
  collection: 'В коллекции',
  unknown: 'Судьба неизвестна',
  scrapped: 'Разобрана',
};

export const SOURCE_LABELS: Record<string, string> = {
  drom: 'Drom.ru',
  avito: 'Avito',
  auto_ru: 'Auto.ru',
  autoria: 'AutoRIA',
  drive2: 'Drive2',
  carspotter: 'Carspotter',
  rdw: 'RDW (NL)',
  kufar: 'Kufar (BY)',
  opelrekord: 'Форум OpelRekord.ru',
  oldcarfoto: 'OldCarFoto.ru',
  nomerogram: 'Nomerogram.ru',
  commons: 'Commons',
  import: 'Импорт',
  manual: 'Вручную',
};

export const SOURCE_SITES: Record<string, string> = {
  drom: 'https://www.drom.ru',
  avito: 'https://www.avito.ru',
  auto_ru: 'https://auto.ru',
  autoria: 'https://auto.ria.com',
  drive2: 'https://www.drive2.ru',
  kufar: 'https://auto.kufar.by',
  opelrekord: 'https://opelrekord.ru',
  oldcarfoto: 'https://oldcarfoto.ru',
  nomerogram: 'https://nomerogram.ru',
};

export const TRANSMISSION_LABELS: Record<string, string> = {
  '4MT': '4-ст. МКПП',
  '5MT': '5-ст. МКПП',
  '3AT': '3-ст. АКПП',
};

export const FUEL_LABELS: Record<string, string> = {
  petrol: 'бензин',
  diesel: 'дизель',
};

/** Грубое соответствие простого цвета кузова (рус.) и оттенка для кружка. */
export const SIMPLE_COLOR_HEX: Record<string, string> = {
  'красный': '#c0392b',
  'оранжевый': '#e67e22',
  'жёлтый': '#f1c40f',
  'зелёный': '#27ae60',
  'голубой': '#5dade2',
  'синий': '#2c3e50',
  'фиолетовый': '#8e44ad',
  'розовый': '#e91e63',
  'коричневый': '#795548',
  'белый': '#ecf0f1',
  'серый': '#95a5a6',
  'чёрный': '#1a1a1a',
  'бежевый': '#c9b89a',
  'золотистый': '#d4af37',
  'бирюзовый': '#40e0d0',
  'серебристый': '#bdc3c7',
};

export function simpleColorHex(name: string | null | undefined): string | null {
  if (!name) return null;
  return SIMPLE_COLOR_HEX[String(name).toLowerCase().trim()] || null;
}

export const actionLabel = (action: string) =>
  ({
    create: 'создано',
    update: 'изменено',
    delete: 'удалено',
    import: 'импорт',
  })[action] || action;

const nf = new Intl.NumberFormat('ru-RU');

export function fmtNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return nf.format(Number(value));
}

export function fmtPrice(car: Pick<Car, 'price' | 'currency'>): string {
  if (car.price === null || car.price === undefined) return 'цена не указана';
  const symbol = { RUB: '₽', EUR: '€', USD: '$', BYN: 'BYN', KZT: '₸', UAH: '₴' }[
    car.currency || ''
  ] || car.currency || '';
  return `${nf.format(car.price)} ${symbol}`.trim();
}

export function fmtKm(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${nf.format(value)} км`;
}

export function fmtPower(power: number | null, fuel?: string | null): string {
  if (!power) return '—';
  return `${power} л.с.${fuel === 'diesel' ? ' · дизель' : ''}`;
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('ru-RU', {
    timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

export function carTitle(car: Car): string {
  return `${car.year} · ${BODY_LABELS[car.body] || car.body}`;
}

export function carSubtitle(car: Car): string {
  const parts = [car.engine_label, car.color_name, car.city].filter(Boolean);
  return parts.join(' · ');
}

export function initials(car: Car): string {
  return `${String(car.year).slice(2)}${car.series.replace('E', '')}`;
}

export function bodySortLabel(car: Car): string {
  return BODY_SHORT[car.body] || car.body;
}
