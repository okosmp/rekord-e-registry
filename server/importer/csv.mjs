/** Минимальный CSV-парсер/сериализатор без зависимостей (RFC4180-ish). */

function detectDelimiter(sample) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (const ch of sample) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch] += 1;
  }
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
}

export function parseCsv(input) {
  const text = String(input).replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(text.slice(0, 5000));
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }

  const nonEmpty = rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  if (!nonEmpty.length) return { headers: [], rows: [] };
  const headers = nonEmpty[0].map((h) => h.trim());
  const objects = nonEmpty.slice(1).map((cells) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = cells[idx] === undefined ? '' : cells[idx];
    });
    return obj;
  });
  return { headers, rows: objects };
}

const escapeCell = (value) => {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(columns, rows) {
  const head = columns.map((c) => escapeCell(c.label ?? c.key)).join(',');
  const body = rows
    .map((row) => columns.map((c) => escapeCell(c.get ? c.get(row) : row[c.key])).join(','))
    .join('\n');
  return `${head}\n${body}\n`;
}
