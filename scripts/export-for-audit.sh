#!/usr/bin/env bash
# Собирает автономный пакет для внешнего аудита (ChatGPT и т.п.):
# исходники, схема БД, профиль данных, выборка записей и досье — в одну папку и zip.
#
#   bash scripts/export-for-audit.sh            # → audit-out/ и audit-out.zip
#   bash scripts/export-for-audit.sh /tmp/x     # в свой каталог
#
# В пакет НЕ попадают: node_modules, dist, public/images (205 МБ фото),
# кэши, .pid, логи и сама база .db (вместо неё — schema.sql + профиль + CSV).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

OUT="${1:-$ROOT/audit-out}"
DB="${REKORD_DATA_DIR:-$ROOT/data}/rekord.db"
STAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"

rm -rf "$OUT"
mkdir -p "$OUT/source" "$OUT/data"

echo "→ исходники"
rsync -a --exclude node_modules --exclude dist --exclude .git \
      --exclude '*.log' --exclude '*.pid' --exclude '*.traineddata' \
      --exclude 'public/images' --exclude 'data' --exclude 'audit-out*' \
      --exclude '.ollama' --exclude 'screenshots' \
      ./ "$OUT/source/"

echo "→ схема БД и профиль данных"
python3 - "$DB" "$OUT/data" <<'PY'
import sqlite3, sys, json, collections, csv, random
db_path, out = sys.argv[1], sys.argv[2]
c = sqlite3.connect(db_path)
c.row_factory = sqlite3.Row
q = lambda s, *a: c.execute(s, a).fetchall()

# 1. Схема
with open(f"{out}/schema.sql", "w") as f:
    f.write("-- Схема data/rekord.db (sqlite_master)\n\n")
    for r in q("select sql from sqlite_master where sql is not null order by type desc, name"):
        f.write(r["sql"].strip() + ";\n\n")

# 2. Профиль
lines = ["# Профиль данных data/rekord.db", "",
         f"Снимок: {__import__('datetime').datetime.utcnow():%Y-%m-%d %H:%M} UTC", "",
         "## Таблицы", "", "| Таблица | Строк |", "|---|---|"]
tables = [r["name"] for r in q("select name from sqlite_master where type='table' and name not like 'sqlite%' order by name")]
for t in tables:
    lines.append(f"| `{t}` | {q(f'select count(*) from {t}')[0][0]} |")

tot = q("select count(*) from cars")[0][0]
lines += ["", "## Заполненность полей `cars`", "", "| Поле | Заполнено | Доля |", "|---|---|---|"]
for col in [r[1] for r in q("pragma table_info(cars)")]:
    n = q(f"select count(*) from cars where {col} is not null and {col}<>''")[0][0]
    lines.append(f"| `{col}` | {n} | {100*n/tot:.1f}% |")

def dist(title, sql):
    lines.extend(["", f"## {title}", "", "| Значение | Записей |", "|---|---|"])
    for r in q(sql):
        lines.append(f"| {r[0] if r[0] not in (None, '') else '*(пусто)*'} | {r[1]} |")

dist("Источник", "select source, count(*) n from cars group by source order by n desc")
dist("Серия", "select series, count(*) n from cars group by series order by n desc")
dist("Кузов", "select body, count(*) n from cars group by body order by n desc")
dist("Год", "select year, count(*) n from cars group by year order by year")
dist("Страна", "select country, count(*) n from cars group by country order by n desc")
dist("color_simple", "select color_simple, count(*) n from cars group by color_simple order by n desc")
dist("color_source", "select color_source, count(*) n from cars group by color_source order by n desc")
dist("Статус", "select status, count(*) n from cars group by status order by n desc")
dist("kind фото", "select kind, count(*) n from photos group by kind order by n desc")
dist("Действие в журнале", "select action, count(*) n from changes group by action order by n desc")

lines += ["", "## Фото", "",
          f"- фото всего: {q('select count(*) from photos')[0][0]}",
          f"- машин без фото: {q('select count(*) from cars where id not in (select car_id from photos)')[0][0]}",
          f"- в среднем фото на машину: {q('select round(avg(cnt),2) from (select count(*) cnt from photos group by car_id)')[0][0]}"]
open(f"{out}/data-profile.md", "w").write("\n".join(lines) + "\n")

# 3. Выборка записей
cols = ["registry_no","series","year","body","doors","engine_label","displacement","power","fuel",
        "transmission","drivetrain","color_name","color_simple","color_source","country","city",
        "price","currency","mileage","status","source","source_url","plate","vin","owner",
        "notes","demo","created_at","updated_at"]
rows = q(f"select {','.join(cols)} from cars order by random() limit 300")
with open(f"{out}/sample-cars-300.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(cols)
    for r in rows: w.writerow([r[k] for k in cols])

# 4. Полная выгрузка без персональных полей (owner, notes)
pub = [c for c in cols if c not in ("owner", "notes")]
with open(f"{out}/cars-public.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(pub)
    for r in q(f"select {','.join(pub)} from cars order by registry_no"):
        w.writerow([r[k] for k in pub])

print(f"   schema.sql, data-profile.md, sample-cars-300.csv, cars-public.csv")
PY

echo "→ досье и инструкции"
cp "$ROOT/docs/AUDIT-DOSSIER.md" "$OUT/" 2>/dev/null || true
cp "$ROOT/docs/CHATGPT-ACCESS.md" "$OUT/" 2>/dev/null || true

cat > "$OUT/README.md" <<EOF
# Пакет для аудита проекта «Реестр Opel Rekord E»

Собрано: $STAMP

| Файл | Что внутри |
|---|---|
| \`AUDIT-DOSSIER.md\` | полное досье: архитектура, данные, находки, вопросы к аудиту |
| \`CHATGPT-ACCESS.md\` | как дать ChatGPT доступ к проекту |
| \`source/\` | весь исходный код (server, src, scripts, examples, конфиги) |
| \`data/schema.sql\` | DDL базы (все таблицы и индексы) |
| \`data/data-profile.md\` | профиль данных: заполненность полей и распределения |
| \`data/sample-cars-300.csv\` | случайная выборка 300 записей со всеми полями (**включает \`owner\` и \`notes\` — персональные данные, только для приватного аудита**) |
| \`data/cars-public.csv\` | вся база без персональных полей (\`owner\`, \`notes\`) |

В пакет намеренно не включены: \`node_modules\`, \`dist\`, \`public/images\` (205 МБ фото),
\`.env\`, логи, \`.pid\` и сама база \`.db\` (6 МБ бинарника ChatGPT не прочитает).
EOF

echo "→ zip"
( cd "$(dirname "$OUT")" && rm -f "$(basename "$OUT").zip" && zip -qr "$(basename "$OUT").zip" "$(basename "$OUT")" )

echo
echo "готово: $OUT"
du -sh "$OUT" "$(dirname "$OUT")/$(basename "$OUT").zip"
find "$OUT" -maxdepth 2 -type f | sed "s#$OUT#  #" | sort | head -20
