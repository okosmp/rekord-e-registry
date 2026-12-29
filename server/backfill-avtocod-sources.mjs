#!/usr/bin/env node
// Backfill: add 'avtocod' to sources for all cars that had year updated by avtocod
// or have avtocod in notes. Also add a note if missing.
import { all } from './db.mjs';
import { getCar, updateCar } from './store.mjs';

// Collect car IDs from two sources:
// 1. Cars with avtocod in notes
// 2. Cars with avtocod year changes in changes table
const idSet = new Set();
const fromNotes = all("SELECT id FROM cars WHERE notes LIKE '%avtocod%'");
for (const r of fromNotes) idSet.add(r.id);
const fromChanges = all("SELECT DISTINCT car_id FROM changes WHERE field = 'year' AND note LIKE '%avtocod%'");
for (const r of fromChanges) idSet.add(r.car_id);

const ids = [...idSet];
console.log('Total cars to process:', ids.length);

let updated = 0, skipped = 0, errors = 0, noted = 0;
for (const id of ids) {
  try {
    const car = getCar(id);
    if (!car) { skipped++; continue; }
    const currentSources = Array.isArray(car.sources) ? car.sources : (car.source ? [car.source] : []);
    const patch = {};
    let hasChange = false;

    // Add avtocod to sources
    if (!currentSources.includes('avtocod')) {
      patch.sources = [...new Set([...currentSources, 'avtocod'])];
      hasChange = true;
    }

    // Add note if missing
    const hasAvtocodNote = (car.notes || '').includes('avtocod');
    if (!hasAvtocodNote) {
      patch.notes = (car.notes || '') + '\n\n⚠ avtocod.ru: год выпуска уточнён';
      hasChange = true;
      noted++;
    }

    if (hasChange) {
      updateCar(car.id, patch, { note: 'backfill: добавлен источник avtocod' });
      updated++;
    } else {
      skipped++;
    }
  } catch (e) {
    errors++;
    console.log('error:', id, e.message);
  }
}
console.log(`Updated: ${updated}, skipped: ${skipped}, noted: ${noted}, errors: ${errors}`);
