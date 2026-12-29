import { runCollect, COLLECTORS } from './collect.mjs';

/** CLI: npm run collect [-- --only=rdw,commons,wikipedia] [-- --limit=80] */
function arg(name, fallback) {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const only = String(arg('only', COLLECTORS.join(',')))
  .split(',')
  .map((s) => s.trim())
  .filter((s) => COLLECTORS.includes(s));

const limit = Number(arg('limit', '')) || undefined;

if (!only.length) {
  console.error(`Нечего собирать. Доступные источники: ${COLLECTORS.join(', ')}`);
  process.exit(1);
}

console.log(`Сбор из открытых источников: ${only.join(', ')}${limit ? ` (лимит ${limit})` : ''}`);

try {
  const report = await runCollect({ only, limit, onProgress: (line) => console.log(`· ${line}`) });
  for (const line of report.log) console.log(`  ${line}`);
  const archive = report.archive;
  console.log(
    `Готово. Фотоархив: ${archive.photos} снимков, справок: ${archive.facts}.`,
  );
} catch (err) {
  console.error(`Сбор не удался: ${err.message}`);
  process.exit(1);
}
