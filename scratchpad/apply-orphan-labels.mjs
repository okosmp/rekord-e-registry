import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, mkdirSync } from 'node:fs';
const ROOT='/workspace/chats/1c58288e6b6a5237754e0972';
const db=new DatabaseSync(ROOT+'/data/rekord.db');
db.exec('PRAGMA busy_timeout=30000');
const APPLY=process.argv.includes('--apply');
const TS=new Date().toISOString();
const BATCH='orphan-label-match-'+TS.replace(/[-:.TZ]/g,'').slice(0,14);
mkdirSync(ROOT+'/data/backups',{recursive:true});
if (APPLY) {
  db.exec("VACUUM INTO '"+ROOT+"/data/backups/orphan-labels-"+TS.replace(/[-:.TZ]/g,'').slice(0,14)+".db'");
}
const logPath=ROOT+'/data/orphan-label-match-log.jsonl';
const photos=db.prepare(`
  SELECT p.id, p.car_id, p.hidden, p.disputed, p.url,
         (SELECT COUNT(*) FROM photos p2 WHERE p2.car_id=p.car_id AND p2.hidden=0 AND p2.disputed=0) AS visibleInCard
  FROM photos p
  WHERE EXISTS (SELECT 1 FROM photo_labels pl WHERE pl.phash=p.phash AND NOT EXISTS (SELECT 1 FROM photos p3 WHERE p3.id=pl.photo_id) AND pl.phash IS NOT NULL AND pl.phash<>'')
`).all();
let keepRestored=0, junkHidden=0, skippedLast=0;
const actions=[];
for (const p of photos) {
  const labels=db.prepare(`
    SELECT DISTINCT pl.label FROM photo_labels pl
    WHERE pl.phash=(SELECT phash FROM photos WHERE id=?)
      AND NOT EXISTS (SELECT 1 FROM photos p3 WHERE p3.id=pl.photo_id)
      AND pl.phash IS NOT NULL AND pl.phash<>''
  `).all(p.id).map(x=>x.label);
  const hasKeep=labels.includes('keep');
  const hasJunk=labels.includes('junk');
  if (hasKeep && (p.hidden||p.disputed)) {
    actions.push({id:p.id, action:'restore-keep', hidden:p.hidden, disputed:p.disputed});
    if (APPLY) {
      if (p.hidden) db.prepare('UPDATE photos SET hidden=0, hidden_reason=NULL WHERE id=?').run(p.id);
      if (p.disputed) db.prepare('UPDATE photos SET disputed=0, disputed_reason=NULL, disputed_at=NULL WHERE id=?').run(p.id);
      db.prepare("INSERT INTO changes (ts,car_id,registry_no,action,field,old_value,new_value,note,batch_id) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(TS, p.car_id, null, 'photo_restore_orphan_keep', 'hidden/disputed', '1', '0', 'matched orphan keep label by phash', BATCH);
      keepRestored++;
    }
  }
  if (hasJunk && !p.hidden && !p.disputed) {
    if (p.visibleInCard <= 1) { skippedLast++; continue; }
    actions.push({id:p.id, action:'hide-junk', visibleInCard:p.visibleInCard});
    if (APPLY) {
      db.prepare("UPDATE photos SET hidden=1, hidden_reason='orphan-label-junk' WHERE id=?").run(p.id);
      db.prepare("INSERT INTO changes (ts,car_id,registry_no,action,field,old_value,new_value,note,batch_id) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(TS, p.car_id, null, 'photo_hide_orphan_junk', 'hidden', '0', '1', 'matched orphan junk label by phash', BATCH);
      junkHidden++;
    }
  }
}
console.log('APPLY:', APPLY);
console.log('keep-restore:', keepRestored, 'junk-hide:', junkHidden, 'skipped-last-photo:', skippedLast);
console.log('total actions:', actions.length);
if (APPLY) {
  for (const a of actions) appendFileSync(logPath, JSON.stringify(a)+'\n');
  console.log('log:', logPath);
}
