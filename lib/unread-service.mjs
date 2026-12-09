import {HubError,metaRequest} from './meta.mjs';
import {cursorParams,pageCursor} from './social-api.mjs';
import {conversationRecipient} from './social-policy.mjs';
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
export async function readPageUnread(context,read=metaRequest){
  // Sum complete Messenger conversation counters. Page-level counters can
  // differ in meaning and must not be mixed with per-conversation messages.
  // Never present truncated pagination or an absent field as an exact zero.
  let after='',total=0;const cursors=new Set(),ids=new Set();
  for(let n=0;n<5;n++){
    const params=cursorParams(after,'id,unread_count,participants{id}',100);params.set('platform','messenger');
    const result=await read(context.version,`${context.pageId}/conversations?${params}`,context.token);
    if(!Array.isArray(result.data))throw new HubError('Chưa đọc được số tin chưa đọc.',502);
    for(const item of result.data){conversationRecipient(item,context.pageId);if(typeof item.id!=='string'||count(item.unread_count)===null)throw new HubError('Facebook chưa cung cấp số chưa đọc đầy đủ.',502);if(!ids.has(item.id)){ids.add(item.id);total+=item.unread_count;}}
    if(!result.paging?.next)return total;
    const next=pageCursor(result);if(!next||cursors.has(next))throw new HubError('Chưa tải đủ số tin chưa đọc.',502);cursors.add(next);after=next;
  }
  throw new HubError('Hộp thư lớn; chưa xác nhận được tổng số chưa đọc. Xem trên Facebook.',502);
}
export function unreadRepository(db){return{
  async get(pageId){return db.prepare('SELECT count,checked,revision,error FROM page_unread_counts WHERE page_id=?').bind(pageId).first();},
  async claim(pageId,revision,now){const lease=crypto.randomUUID();const row=await db.prepare("INSERT INTO page_unread_counts(page_id,count,checked,revision,error,lease,lock_until) VALUES (?,NULL,0,0,NULL,?,?) ON CONFLICT(page_id) DO UPDATE SET lease=excluded.lease,lock_until=excluded.lock_until WHERE page_unread_counts.lock_until<? AND (page_unread_counts.checked<? OR page_unread_counts.revision<>?) RETURNING page_id").bind(pageId,lease,now+120000,now,now-30000,revision).first();return row?lease:null;},
  async save(pageId,lease,revision,value,error,now){await db.prepare('UPDATE page_unread_counts SET count=?,checked=?,revision=?,error=?,lease=NULL,lock_until=0 WHERE page_id=? AND lease=?').bind(value,now,revision,error,pageId,lease).run();},
};}
export async function cachedUnread(pageId,revision,repository,load,now=Date.now()){
  const view=row=>({pageId,count:row&&!row.error&&row.revision===revision&&row.checked>now-30000?count(row.count):null,checked:row?.checked||0,error:row?.error||null});
  const old=await repository.get(pageId);if(old&&old.checked>now-30000&&old.revision===revision)return view(old);
  const lease=await repository.claim(pageId,revision,now);if(!lease)return view(await repository.get(pageId));
  try{const value=await load();if(count(value)===null)throw new Error('Invalid counter');await repository.save(pageId,lease,revision,value,null,Date.now());}
  catch(error){await repository.save(pageId,lease,revision,null,error instanceof HubError?error.message:'Chưa cập nhật được số chưa đọc.',Date.now());}
  return view(await repository.get(pageId));
}
export function unreadSummary(rows){const known=rows.filter(row=>count(row.count)!==null);return{total:known.reduce((n,row)=>n+row.count,0),complete:known.length===rows.length,knownPages:known.length,totalPages:rows.length};}
