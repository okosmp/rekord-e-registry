import json, sqlite3
ROOT='/workspace/chats/1c58288e6b6a5237754e0972'
cur = sqlite3.connect(ROOT+'/data/rekord.db'); cur.row_factory=sqlite3.Row
snap = sqlite3.connect(ROOT+'/tmp/zipdb/rekord.db'); snap.row_factory=sqlite3.Row
ocr = json.load(open(ROOT+'/tmp/ocr-map.json'))['ocr']
# car maps
curCars = {r['id']: dict(r) for r in cur.execute('SELECT * FROM cars').fetchall()}
snapCars = {r['id']: dict(r) for r in snap.execute('SELECT * FROM cars').fetchall()}
# registry by id helper
def carinfo(cid, source='cur'):
    m = curCars if source=='cur' else snapCars
    c = m.get(cid)
    if not c: return {'id':cid,'registry_no':None,'plate':None,'exists':False}
    return {'id':cid,'registry_no':c.get('registry_no'),'plate':c.get('plate'),'exists':True}
# reassign log index
ra = [json.loads(l) for l in open(ROOT+'/data/reassign-log.jsonl')]
ra_by_photo = {}
for r in ra:
    ra_by_photo.setdefault(r['photo_id'], []).append(r)
rl = [json.loads(l) for l in open(ROOT+'/data/photo-registry-repair-log.jsonl')]
rl_by_photo = {}
for r in rl:
    if 'photo_id' in r:
        rl_by_photo.setdefault(r['photo_id'], []).append(r)

d = json.load(open(ROOT+'/scratchpad/diff_photos.json'))
changed = d['changed']

def canon(s):
    # simple uppercase, keep
    return (s or '').strip().upper()

out = []
for pid, old_car, new_car in changed:
    sp = snap.execute('SELECT * FROM photos WHERE id=?',(pid,)).fetchone()
    cp = cur.execute('SELECT * FROM photos WHERE id=?',(pid,)).fetchone()
    ocrval = ocr.get(str(pid))
    # old car info: snapshot car; if not in current, mark merged
    old_snap = snapCars.get(old_car)
    old_cur = curCars.get(old_car)
    new_cur = curCars.get(new_car)
    # merge target? find if old_car absent in current
    merged_note = None
    if old_car not in curCars:
        # find registry in snapshot
        reg = old_snap.get('registry_no') if old_snap else None
        # find current car with same registry
        if reg:
            for c in curCars.values():
                if c.get('registry_no')==reg:
                    merged_note = 'same registry in current: '+c['id']
    entry = {
      'photo_id': pid,
      'url': cp['url'],
      'hidden': cp['hidden'],
      'disputed': cp['disputed'],
      'disputed_reason': cp['disputed_reason'],
      'old_car_id': old_car,
      'old_registry': old_snap.get('registry_no') if old_snap else None,
      'old_plate': old_snap.get('plate') if old_snap else None,
      'old_car_exists_current': old_car in curCars,
      'new_car_id': new_car,
      'new_registry': new_cur.get('registry_no') if new_cur else None,
      'new_plate': new_cur.get('plate') if new_cur else None,
      'ocr': ocrval,
      'reassign_entries': ra_by_photo.get(pid, []),
      'repair_entries': rl_by_photo.get(pid, []),
    }
    out.append(entry)

json.dump(out, open(ROOT+'/scratchpad/changed128.json','w'), ensure_ascii=False, indent=1)
print('written', len(out))
