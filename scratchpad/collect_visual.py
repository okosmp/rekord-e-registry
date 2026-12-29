import sqlite3, json, os

ROOT='/workspace/chats/1c58288e6b6a5237754e0972'
cur=sqlite3.connect(ROOT+'/data/rekord.db')
snap=sqlite3.connect(ROOT+'/tmp/zipdb/rekord.db')
ocr=json.load(open(ROOT+'/tmp/ocr-map.json'))['ocr']

def file_exists(url):
    if not url: return False
    p=ROOT+'/public'+url
    return os.path.exists(p)

def car_info(cur, reg):
    r=cur.execute("""SELECT id,registry_no,year,series,city,color_name,source,source_url,created_at,vin FROM cars WHERE registry_no=?""",(reg,)).fetchone()
    if not r: return None
    keys=['id','registry_no','year','series','city','color_name','source','source_url','created_at','vin']
    return dict(zip(keys,r))

def photos_for_car(cur, car_id, has_hidden=True):
    if has_hidden:
        rows=cur.execute("""SELECT id,url,created_at,hidden,disputed,disputed_reason,phash FROM photos WHERE car_id=? ORDER BY id""",(car_id,)).fetchall()
    else:
        rows=cur.execute("""SELECT id,url,created_at,disputed,disputed_reason,phash FROM photos WHERE car_id=? ORDER BY id""",(car_id,)).fetchall()
    out=[]
    for r in rows:
        if has_hidden:
            pid,url,created,hidden,disp,reason,ph=r
        else:
            pid,url,created,disp,reason,ph=r
            hidden=None
        out.append({
            'photo_id':pid,
            'url':url,
            'file_exists':file_exists(url),
            'created_at':created,
            'hidden':hidden,
            'disputed':disp,
            'disputed_reason':reason,
            'ocr':ocr.get(str(pid)),
            'phash':ph,
        })
    return out

# 8 merge pairs
merge_pairs=[]
pairs=[
 ("RE-1977-592","RE-1986-504"),
 ("RE-1984-366","RE-1984-390"),
 ("RE-1983-386","RE-1983-224"),
 ("RE-1986-286","RE-1986-462"),
 ("RE-1984-266","RE-1985-398"),
 ("RE-1977-180","RE-1981-083"),
 ("RE-1980-188","RE-1980-192"),
 ("RE-1985-265","RE-1985-376"),
]
for old_reg,new_reg in pairs:
    old_car_snap=car_info(snap, old_reg)
    new_car_cur=car_info(cur, new_reg)
    # old photos from snapshot
    old_photos_snap=[]
    if old_car_snap:
        old_photos_snap=photos_for_car(snap, old_car_snap['id'], has_hidden=False)
    # current status for old photos
    for p in old_photos_snap:
        st=cur.execute("SELECT car_id,hidden,disputed,disputed_reason FROM photos WHERE id=?",(p['photo_id'],)).fetchone()
        if st:
            p['current_car_id']=st[0]
            p['current_hidden']=st[1]
            p['current_disputed']=st[2]
            p['current_disputed_reason']=st[3]
        else:
            p['current_car_id']=None
    new_photos_cur=photos_for_car(cur, new_car_cur['id']) if new_car_cur else []
    merge_pairs.append({
        'old_reg':old_reg,
        'new_reg':new_reg,
        'old_car_snapshot':old_car_snap,
        'new_car_current':new_car_cur,
        'old_photos_from_snapshot':old_photos_snap,
        'new_photos_current':new_photos_cur,
    })

# phash pair 143/323
phash_ids=[40611,40612,40613,40614,40615,40616,40617,40618,41522,41523,41524,41525,41526,41527,41528,41529]
phash_photos=[]
for pid in phash_ids:
    r=cur.execute("SELECT id,car_id,url,created_at,hidden,disputed,disputed_reason,phash FROM photos WHERE id=?",(pid,)).fetchone()
    if r:
        phash_photos.append({
            'photo_id':r[0],
            'car_id':r[1],
            'car_reg':cur.execute("SELECT registry_no FROM cars WHERE id=?",(r[1],)).fetchone()[0],
            'url':r[2],
            'file_exists':file_exists(r[2]),
            'created_at':r[3],
            'hidden':r[4],
            'disputed':r[5],
            'disputed_reason':r[6],
            'ocr':ocr.get(str(r[0])),
            'phash':r[7],
        })
    else:
        phash_photos.append({'photo_id':pid,'missing_in_db':True})

# near 9
near_ids=[3336,3481,3060,3296,4326,6926,32323,7441,41524]
# map method/ocr/from/to from reassign-log
import collections
reassign=[json.loads(l) for l in open(ROOT+'/data/reassign-log.jsonl') if l.strip()]
byphoto=collections.defaultdict(list)
for r in reassign:
    byphoto[r['photo_id']].append(r)
repair=[json.loads(l) for l in open(ROOT+'/data/photo-registry-repair-log.jsonl') if l.strip()]
repair_byphoto=collections.defaultdict(list)
for r in repair:
    repair_byphoto[r.get('photo_id')].append(r)

near_photos=[]
for pid in near_ids:
    r=cur.execute("SELECT id,car_id,url,created_at,hidden,disputed,disputed_reason,phash FROM photos WHERE id=?",(pid,)).fetchone()
    recs=byphoto.get(pid,[])
    near_recs=[x for x in recs if str(x.get('method','')).startswith('near-lev')]
    info={
        'photo_id':pid,
        'current_car_id':r[1] if r else None,
        'current_car_reg': (cur.execute("SELECT registry_no FROM cars WHERE id=?",(r[1],)).fetchone()[0] if r else None),
        'url':r[2] if r else None,
        'file_exists':file_exists(r[2]) if r else False,
        'created_at':r[3] if r else None,
        'hidden':r[4] if r else None,
        'disputed':r[5] if r else None,
        'disputed_reason':r[6] if r else None,
        'ocr':ocr.get(str(pid)),
        'near_records':[
            {
                'method':x.get('method'),
                'from_car_reg': (snap.execute("SELECT registry_no FROM cars WHERE id=?",(x['from_car'],)).fetchone()[0] if snap.execute("SELECT 1 FROM cars WHERE id=?",(x['from_car'],)).fetchone() else x['from_car']),
                'to_car_reg': (snap.execute("SELECT registry_no FROM cars WHERE id=?",(x['to_car'],)).fetchone()[0] if snap.execute("SELECT 1 FROM cars WHERE id=?",(x['to_car'],)).fetchone() else x['to_car']),
                'ocr_plate':x.get('ocr_plate'),
                'ts':x.get('ts'),
            } for x in near_recs
        ],
        'repair_records':[x for x in repair_byphoto.get(pid,[])],
    }
    near_photos.append(info)

data={
 'merge_pairs':merge_pairs,
 'phash_pair':{'car_regs':['RE-1984-143','RE-1984-323'],'photos':phash_photos},
 'near_photos':near_photos,
}
json.dump(data, open(ROOT+'/scratchpad/visual_review_data.json','w'), ensure_ascii=False, indent=2)
print('merge pairs:', len(merge_pairs))
for mp in merge_pairs:
    print(mp['old_reg'], '->', mp['new_reg'], 'old_photos=', len(mp['old_photos_from_snapshot']), 'new_photos=', len(mp['new_photos_current']))
print('phash photos:', len(phash_photos), 'missing db:', sum(1 for p in phash_photos if p.get('missing_in_db')))
print('near photos:', len(near_photos))
# file existence summary
missing=0; total=0
for mp in merge_pairs:
    for p in mp['old_photos_from_snapshot']+mp['new_photos_current']:
        total+=1
        if not p['file_exists']: missing+=1
for p in phash_photos:
    if 'file_exists' in p:
        total+=1
        if not p['file_exists']: missing+=1
for p in near_photos:
    if p.get('url'):
        total+=1
        if not p['file_exists']: missing+=1
print('total photos checked:', total, 'missing files:', missing)
