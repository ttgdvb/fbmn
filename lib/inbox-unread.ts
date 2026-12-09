import {database,signedIn,config,secretKey} from './core';
import {decrypt} from './security.mjs';
import {socialCapabilities} from './social-policy.mjs';
import {cachedUnread,readPageUnread,unreadRepository,unreadSummary} from './unread-service.mjs';
type Row=Record<string,any>;
export async function getInboxUnread(r:Request){
  const user=await signedIn(r),db=database(),cursor=new URL(r.url).searchParams.get('after')||'';
  if(cursor&&!/^\d{1,100}$/.test(cursor))return Response.json({error:'Con trỏ Page chưa hợp lệ.'},{status:400});
  const rows=await db.prepare(`SELECT p.id,p.tasks,p.token,p.status,c.scopes,c.status AS connection_status,COALESCE(s.revision,0) AS revision FROM pages p JOIN connections c ON c.id=p.connection_id LEFT JOIN page_access a ON a.page_id=p.id AND a.user_id=? LEFT JOIN page_signals s ON s.page_id=p.id WHERE (?=1 OR a.can_message=1) AND p.id>? ORDER BY p.id LIMIT 51`).bind(user.id,user.owner?1:0,cursor).all<Row>();
  const list=rows.results.slice(0,50),counts:Row[]=[],repo=unreadRepository(db);let position=0,provider:ReturnType<typeof config>|null=null;
  async function worker(){while(position<list.length){const page=list[position++],ready=socialCapabilities(page).messaging;if(!ready.ready){counts.push({pageId:page.id,count:null,checked:0,error:ready.reason});continue;}
    // Version the revision so pre-upgrade Page counters cannot remain fresh.
    counts.push(await cachedUnread(page.id,page.revision*2+1,repo,async()=>{provider||=config();const c=await provider;return readPageUnread({pageId:page.id,version:c.graphVersion,token:await decrypt(page.token,secretKey())});}));
  }}
  await Promise.all(Array.from({length:Math.min(3,list.length)},()=>worker()));
  counts.sort((a,b)=>a.pageId.localeCompare(b.pageId));
  return Response.json({pages:counts,...unreadSummary(counts),after:rows.results.length>50?list[list.length-1].id:null},{headers:{'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
}
