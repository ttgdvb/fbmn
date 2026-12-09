import {encrypt,decrypt} from './security.mjs';
import {HubError} from './meta.mjs';

export function bulkRepository(db,key,userId){
  const stamp=()=>new Date().toISOString();
  async function decode(row){return row?{...row,payload:JSON.parse(await decrypt(row.payload,key)),media:JSON.parse(row.media)}:null;}
  return {
    async get(id){return decode(await db.prepare('SELECT * FROM bulk_posts WHERE id=? AND user_id=?').bind(id,userId).first());},
    async list(){const rows=await db.prepare("SELECT * FROM bulk_posts WHERE user_id=? ORDER BY CASE WHEN status IN ('completed','expired') THEN 1 ELSE 0 END,created DESC LIMIT 20").bind(userId).all();return Promise.all(rows.results.map(decode));},
    async create(id,hash,payload,targets,media,expires){
      const now=stamp(),statements=[db.prepare('INSERT INTO bulk_posts (id,user_id,payload,request_hash,media,status,expires,created,updated) VALUES (?,?,?,?,?,?,?,?,?)').bind(id,userId,await encrypt(JSON.stringify(payload),key),hash,JSON.stringify(media),media.length?'uploading':'ready',expires,now,now)];
      for(const page of targets)statements.push(db.prepare("INSERT INTO bulk_targets (id,batch_id,page_id,page_name,action_id,status,updated) VALUES (?,?,?,?,?,'pending',?)").bind(crypto.randomUUID(),id,page.id,page.name,crypto.randomUUID(),now));
      try{await db.batch(statements);}catch(error){const existing=await this.get(id);if(!existing||existing.request_hash!==hash)throw error;}
      return this.get(id);
    },
    async targets(batchId){return (await db.prepare('SELECT t.* FROM bulk_targets t JOIN bulk_posts b ON b.id=t.batch_id WHERE t.batch_id=? AND b.user_id=? ORDER BY t.page_name').bind(batchId,userId).all()).results;},
    async target(batchId,id){return db.prepare('SELECT t.* FROM bulk_targets t JOIN bulk_posts b ON b.id=t.batch_id WHERE t.batch_id=? AND t.id=? AND b.user_id=?').bind(batchId,id,userId).first();},
    async lockMedia(id){const lease=crypto.getRandomValues(new Uint32Array(1))[0]+1;return await db.prepare("UPDATE bulk_posts SET upload_lock=?,updated=? WHERE id=? AND user_id=? AND status='uploading' AND (upload_lock=0 OR updated<?) RETURNING id").bind(lease,stamp(),id,userId,new Date(Date.now()-120000).toISOString()).first()?lease:null;},
    async releaseMedia(id,lease){await db.prepare('UPDATE bulk_posts SET upload_lock=0 WHERE id=? AND user_id=? AND upload_lock=?').bind(id,userId,lease).run();},
    async saveMedia(id,media,status,lease,keepLocked=false){const saved=await db.prepare('UPDATE bulk_posts SET media=?,status=?,upload_lock=?,updated=? WHERE id=? AND user_id=? AND upload_lock=? RETURNING id').bind(JSON.stringify(media),status,keepLocked?lease:0,stamp(),id,userId,lease).first();if(!saved)throw new HubError('Tệp đang được xử lý ở màn khác. Làm mới trước khi tiếp tục.',409);},
    async claimTarget(id,from){return !!await db.prepare("UPDATE bulk_targets SET status='processing',lease_expires=?,updated=? WHERE id=? AND status=? AND batch_id IN (SELECT id FROM bulk_posts WHERE user_id=?) RETURNING id").bind(Date.now()+10*60000,stamp(),id,from,userId).first();},
    async finishTarget(id,status,result,error=''){await db.prepare('UPDATE bulk_targets SET status=?,result=?,error=?,lease_expires=0,updated=? WHERE id=? AND batch_id IN (SELECT id FROM bulk_posts WHERE user_id=?)').bind(status,result?JSON.stringify(result):null,error,stamp(),id,userId).run();},
    async retry(id){const row=await db.prepare("UPDATE bulk_targets SET action_id=?,status='pending',result=NULL,error=NULL,attempts=attempts+1,updated=? WHERE id=? AND status='failed' AND batch_id IN (SELECT id FROM bulk_posts WHERE user_id=?) RETURNING id").bind(crypto.randomUUID(),stamp(),id,userId).first();if(!row)throw new HubError('Chỉ được thử lại Page đã báo lỗi rõ ràng. Page thành công hoặc chưa rõ kết quả được giữ nguyên.',409);},
    async complete(id){await db.prepare("UPDATE bulk_posts SET status='completed',updated=? WHERE id=? AND user_id=?").bind(stamp(),id,userId).run();},
  };
}
