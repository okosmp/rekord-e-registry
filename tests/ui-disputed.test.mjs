import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/components/DisputedPhotosPage.tsx', 'utf8');

test('UI has retrain and recognize buttons calling correct APIs', () => {
  assert.ok(src.includes('Переобучить и просканировать'));
  assert.ok(src.includes('Идёт обучение и сканирование…'));
  assert.ok(src.includes('Перезапустить распознавание'));
  assert.ok(src.includes('Распознавание идёт…'));
  assert.ok(src.includes('api.retrainJunk()'));
  assert.ok(src.includes('api.junkRecognize()'));
});

test('UI has exactly three main counters with correct sources', () => {
  assert.ok(src.includes('на проверке'));
  assert.ok(src.includes('возвращено в реестр пользователем'));
  assert.ok(src.includes('скрыто пользователем'));
  assert.ok(src.includes('labels ? labels.keep'));
  assert.ok(src.includes('labels ? labels.junk'));
  assert.ok(!src.includes('data?.manual?.restored'));
  assert.ok(!src.includes('data?.manual?.hidden'));
});

test('UI reason fallback text present', () => {
  assert.ok(src.includes('Причина ранее не зафиксирована'));
  assert.ok(src.includes("p.reason || 'Причина ранее не зафиксирована'"));
});

test('UI retains sort and selection controls', () => {
  assert.ok(src.includes('по уровню спорности'));
  assert.ok(src.includes('Выбрать все'));
  assert.ok(src.includes('Снять выбор'));
  assert.ok(src.includes('Вернуть в реестр'));
  assert.ok(src.includes('Удалить выбранные'));
});
