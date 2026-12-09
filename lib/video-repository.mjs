import {encrypt,decrypt} from './security.mjs';
import {pageActionRepository} from './page-actions.mjs';

export function videoRepository(db,key,user,pageId,audit) {
  const actions=pageActionRepository(db,user,pageId,audit);
  async function decode(row){return row?{id:row.id,userId:row.user_id,pageId:row.page_id,payload:JSON.parse(await decrypt(row.payload,key)),fileSize:row.file_size,session:row.session?await decrypt(row.session,key):null,videoId:row.video_id,startOffset:row.start_offset,endOffset:row.end_offset,state:row.state,expires:row.expires,updated:row.updated}:null;}
  return {
    actions,
    async get(id){return decode(await db.prepare('SELECT * FROM video_uploads WHERE id=? AND user_id=? AND page_id=?').bind(id,user.id,pageId).first());},
    async list(){const rows=await db.prepare('SELECT * FROM video_uploads WHERE user_id=? AND page_id=? ORDER BY updated DESC LIMIT 10').bind(user.id,pageId).all();return Promise.all(rows.results.map(row=>decode(row)));},
    async create(row){await db.prepare('INSERT INTO video_uploads (id,user_id,page_id,payload,file_size,state,expires,updated) VALUES (?,?,?,?,?,?,?,?)').bind(row.id,user.id,pageId,await encrypt(JSON.stringify(row.payload),key),row.fileSize,row.state,row.expires,new Date().toISOString()).run();},
    async claim(id,from,to,offset){return !!await db.prepare('UPDATE video_uploads SET state=?,updated=? WHERE id=? AND user_id=? AND page_id=? AND state=? AND start_offset=? RETURNING id').bind(to,new Date().toISOString(),id,user.id,pageId,from,offset).first();},
    async update(id,patch){
      const columns={state:'state',startOffset:'start_offset',endOffset:'end_offset',session:'session',videoId:'video_id'},fields=[],values=[];
      for(const [name,value]of Object.entries(patch)){if(!columns[name])throw new Error('Invalid upload update');fields.push(`${columns[name]}=?`);values.push(name==='session'?await encrypt(value,key):value);}
      fields.push('updated=?');values.push(new Date().toISOString(),id,user.id,pageId);
      await db.prepare(`UPDATE video_uploads SET ${fields.join(',')} WHERE id=? AND user_id=? AND page_id=?`).bind(...values).run();
    },
  };
}
