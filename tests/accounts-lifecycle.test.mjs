import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {manageAccounts} from '../lib/accounts.ts';

function fixture(){
 const sql=new DatabaseSync(':memory:');for(const name of readdirSync(new URL('../drizzle',import.meta.url)).filter(n=>n.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 sql.exec("INSERT INTO users(id,name,username,salt,password_hash,owner,created) VALUES ('owner','Owner','owner','salt','hash',1,'now'),('staff','Original name','staff','salt','hash',0,'now'),('other','Other','other','salt','hash',0,'now'); INSERT INTO pages(id,connection_id,name,tasks,status,last_sync) VALUES ('12345','local','Local','[]','available','now'); INSERT INTO page_access(user_id,page_id,role,can_publish,can_message,updated) VALUES ('staff','12345','manager',1,1,'now'); INSERT INTO sessions(hash,user_id,expires) VALUES ('local-session','staff',9999999999999); INSERT INTO page_actions(id,user_id,page_id,kind,request_hash,status,result,created,updated) VALUES ('historic-action','staff','12345','publish','hash','succeeded','{}','now','now'); INSERT INTO post_drafts(id,page_id,user_id,content,media,created,updated) VALUES ('historic-draft','12345','staff','encrypted-content','[]','now','now'); INSERT INTO audit_log(id,actor_id,actor_name,action,subject,detail,created) VALUES ('historic-audit','staff','Original name','Test history','staff','','now');");
 const db={prepare(text){let args=[];return{bind(...v){args=v;return this;},async first(){return sql.prepare(text).get(...args)||null;},run(){const result=sql.prepare(text).run(...args);return{meta:{changes:result.changes}};}};},async batch(statements){sql.exec('BEGIN');try{const result=statements.map(s=>s.run());sql.exec('COMMIT');return result;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return{sql,owner:{id:'owner',name:'Owner',owner:1},staff:{id:'staff',name:'Original name',owner:0},run(actor,input){return manageAccounts(db,actor,input);}};
}
const edit=(patch={})=>({action:'updateUser',userId:'staff',name:'Tên đã sửa',username:'staff',originalName:'Original name',originalUsername:'staff',...patch});

test('Editing names preserves Page grants, credentials and sessions; renaming the login ends all sessions',async()=>{
 const f=fixture();try{
 await f.run(f.owner,edit());let row=f.sql.prepare("SELECT * FROM users WHERE id='staff'").get();assert.equal(row.name,'Tên đã sửa');assert.equal(row.password_hash,'hash');assert.equal(f.sql.prepare('SELECT count(*) n FROM sessions').get().n,1);assert.equal(f.sql.prepare('SELECT count(*) n FROM page_access').get().n,1);
 await f.run(f.owner,edit({name:'Tên đã sửa',username:'  Staff.New  ',originalName:'Tên đã sửa'}));row=f.sql.prepare("SELECT * FROM users WHERE id='staff'").get();assert.equal(row.username,'staff.new');assert.equal(row.owner,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM sessions').get().n,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM page_actions').get().n,1);
 const audit=f.sql.prepare("SELECT detail FROM audit_log WHERE action='Sửa thông tin tài khoản' ORDER BY rowid DESC LIMIT 1").get();assert.equal(JSON.parse(audit.detail).before.username,'staff');assert.equal(JSON.parse(audit.detail).after.username,'staff.new');
 }finally{f.sql.close();}
});
test('Invalid, duplicate or stale account edits have no side effects, including reserved deleted usernames',async()=>{
 const f=fixture();try{
 for(const patch of [{name:''},{name:'x'.repeat(81)},{username:'!!'},{username:'other'},{originalName:'stale'}])await assert.rejects(f.run(f.owner,edit(patch)),e=>[400,409].includes(e.status));
 await f.run(f.owner,{action:'deleteUser',userId:'other'});await assert.rejects(f.run(f.owner,edit({username:'other'})),e=>e.status===409);
 const row=f.sql.prepare("SELECT name,username FROM users WHERE id='staff'").get();assert.equal(row.name,'Original name');assert.equal(row.username,'staff');assert.equal(f.sql.prepare('SELECT count(*) n FROM sessions').get().n,1);
 }finally{f.sql.close();}
});
test('Soft deletion atomically revokes sessions and Page rights while retaining every historic record',async()=>{
 const f=fixture();try{
 await f.run(f.owner,{action:'deleteUser',userId:'staff'});const row=f.sql.prepare("SELECT * FROM users WHERE id='staff'").get();assert.ok(row.deleted_at);assert.equal(row.active,0);assert.equal(row.username,'staff');
 for(const table of ['sessions','page_access'])assert.equal(f.sql.prepare(`SELECT count(*) n FROM ${table}`).get().n,0);
 for(const table of ['page_actions','post_drafts'])assert.equal(f.sql.prepare(`SELECT count(*) n FROM ${table}`).get().n,1);
 assert.equal(f.sql.prepare("SELECT actor_name FROM audit_log WHERE id='historic-audit'").get().actor_name,'Original name');
 await f.run(f.owner,{action:'deleteUser',userId:'staff'});assert.equal(f.sql.prepare("SELECT count(*) n FROM audit_log WHERE action='Xóa mềm tài khoản'").get().n,1);
 }finally{f.sql.close();}
});
test('Deleted employees cannot be edited, unlocked, reset or granted Page access; restoration returns them locked without rights',async()=>{
 const f=fixture();try{
 await f.run(f.owner,{action:'deleteUser',userId:'staff'});
 for(const action of [edit(),{action:'setUserActive',userId:'staff',active:true},{action:'resetUserPassword',userId:'staff',password:'Local-testing-2026!'},{action:'savePermissions',userId:'staff',grants:[{pageId:'12345',role:'viewer',canPublish:true}]}])await assert.rejects(f.run(f.owner,action),e=>e.status===409);
 await f.run(f.owner,{action:'restoreUser',userId:'staff'});const row=f.sql.prepare("SELECT * FROM users WHERE id='staff'").get();assert.equal(row.deleted_at,null);assert.equal(row.active,0);assert.equal(row.must_change_password,1);assert.equal(row.username,'staff');assert.equal(f.sql.prepare('SELECT count(*) n FROM page_access').get().n,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM sessions').get().n,0);
 await assert.rejects(f.run(f.owner,{action:'restoreUser',userId:'staff'}),e=>e.status===409);
 }finally{f.sql.close();}
});
test('Only the original owner manages account lifecycle, and employee administration cannot alter or delete that owner',async()=>{
 const f=fixture();try{
 for(const action of [edit(),{action:'deleteUser',userId:'staff'},{action:'restoreUser',userId:'staff'}])await assert.rejects(f.run(f.staff,action),e=>e.status===403);
 for(const action of [edit({userId:'owner'}),{action:'deleteUser',userId:'owner'},{action:'restoreUser',userId:'owner'}])await assert.rejects(f.run(f.owner,action),e=>e.status===403);
 await assert.rejects(f.run(f.owner,{action:'deleteUser',userId:'missing'}),e=>e.status===404);assert.equal(f.sql.prepare("SELECT owner,active,deleted_at FROM users WHERE id='owner'").get().owner,1);
 }finally{f.sql.close();}
});
