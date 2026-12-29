import { createWorker } from 'tesseract.js';
import { join } from 'node:path';
import { analyzeCar } from '../server/plate-pipeline.mjs';
import { loadModel } from '../server/plate-model.mjs';
import { formatPlate } from '../server/plate.mjs';
const ROOT=process.cwd();
const ids = [3029,3228,3269,3425,2744,2745];
const worker = await createWorker('rus+eng', 1, {});
const model = loadModel();
for (const id of ids) {
  const files = [join(ROOT,'public/images/platesmania/pm-'+id+'.jpg')];
  const t0=Date.now();
  const res = await analyzeCar(worker, files, { model, country: 'Россия', year: 1984, source: 'platesmania', maxPhotos: 1 });
  console.log(id, res.status, 'result:', res.result ? `${res.result.plate} (${res.result.confidence}) canon=${res.result.canon}` : null, 'votes:', (res.votes||[]).slice(0,5).map(v=>formatPlate(v.canon)+'('+v.hits+')').join(', '), 'ms', Date.now()-t0);
}
await worker.terminate();
