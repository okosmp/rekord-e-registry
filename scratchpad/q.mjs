import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('data/rekord.db');
const qs = [
 "select count(*) n from photos where attr_source='human'",
 "select count(*) n from photos where angle is not null",
 "select count(*) n from photos where photo_type is not null",
 "select count(*) n from photos where phash is not null",
 "select count(*) n from photos where dhash is not null",
 "select count(*) n from photos where color_hash is not null",
];
for (const q of qs) console.log(q, db.prepare(q).get().n);