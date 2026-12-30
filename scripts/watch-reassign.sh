#!/bin/bash
export TZ=Europe/Moscow
# Ждёт окончания фонового OCR-скана, затем объединяет части и делает ТОЛЬКО
# точные переносы (scripts/reassign-exact.mjs). «Похожие» переносы отменены:
# они оказались ошибочными.
cd /workspace/chats/1c58288e6b6a5237754e0972
while pgrep -f "check_pm_fast" >/dev/null 2>&1; do
  sleep 60
done
echo "scan finished, merging parts" >> /tmp/watch-reassign.log
node -e "
const fs=require('fs');
const files=['data/pm-all-local-report.jsonl','data/scan-a.jsonl','data/scan-b.jsonl','data/scan-c.jsonl','data/scan-d.jsonl'];
const by=new Map();
for(const f of files){
  if(!fs.existsSync(f)) continue;
  for(const ln of fs.readFileSync(f,'utf8').trim().split('\n').filter(Boolean)){
    try{ const r=JSON.parse(ln); if(r.photo_id!=null) by.set(r.photo_id,r); }catch{}
  }
}
fs.writeFileSync('data/pm-all-local-report.jsonl', [...by.values()].map(r=>JSON.stringify(r)).join('\n')+'\n');
console.log('merged unique photos:', by.size);
" >> /tmp/watch-reassign.log 2>&1
echo "running exact reassign" >> /tmp/watch-reassign.log
node scripts/reassign-exact.mjs >> /tmp/watch-reassign.log 2>&1
node scratchpad/fix-md5-dups.mjs --apply >> /tmp/watch-reassign.log 2>&1
node scripts/fill-missing-plates.mjs >> /tmp/watch-reassign.log 2>&1
node scripts/build-review-queue.mjs >> /tmp/watch-reassign.log 2>&1
echo "done" >> /tmp/watch-reassign.log
