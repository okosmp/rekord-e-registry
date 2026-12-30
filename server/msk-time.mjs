// Общее время по Москве (UTC+3) для логов.
// Используется вместо toISOString(), который всегда возвращает UTC.
const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

export function mskDate(date = new Date()) {
  return new Date(date.getTime() + MSK_OFFSET_MS);
}

// "HH:MM:SS" по Москве
export function mskTime(date = new Date()) {
  return mskDate(date).toISOString().slice(11, 19);
}

// ISO-строка с явным смещением +03:00
export function mskIso(date = new Date()) {
  return mskDate(date).toISOString().replace('Z', '+03:00');
}

// "YYYY-MM-DDTHH:MM:SS" без смещения
export function mskStamp(date = new Date()) {
  return mskDate(date).toISOString().replace('Z', '').slice(0, 19);
}