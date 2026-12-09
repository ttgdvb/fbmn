import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { pageActionRepository } from '../lib/page-actions.mjs';
import { runOutbound } from '../lib/outbound-service.mjs';

// Real SQLite executes the generated migrations and production SQL. The small
// adapter supplies the D1 prepare/bind/batch surface, with transaction rollback.
function database() {
  const sqlite = new DatabaseSync(':memory:');
  for (const name of ['0000_cuddly_dazzler','0001_minor_stardust','0002_remarkable_sumo']) sqlite.exec(readFileSync(new URL(`../drizzle/${name}.sql`,import.meta.url),'utf8'));
  sqlite.exec("INSERT INTO users (id,name,username,salt,password_hash,owner,created) VALUES ('staff','Local test','local.test','dummy','dummy',0,'now'); INSERT INTO pages (id,connection_id,name,tasks,selected,branch,status,last_sync) VALUES ('12345','fixture','Local Page','[]',0,'','available','now');");
  const db = {
    prepare(sql) { let args=[]; return { bind(...values) { args=values;return this; }, async first() {return sqlite.prepare(sql).get(...args) || null;}, run() {return sqlite.prepare(sql).run(...args);} }; },
    async batch(statements) {sqlite.exec('BEGIN');try {const results=statements.map(s=>s.run());sqlite.exec('COMMIT');return results;} catch(e) {sqlite.exec('ROLLBACK');throw e;}},
  };
  const audit=(db,user,action,subject,detail)=>db.prepare('INSERT INTO audit_log (id,actor_id,actor_name,action,subject,detail,created) VALUES (?,?,?,?,?,?,?)').bind(crypto.randomUUID(),user.id,user.name,action,subject,detail,new Date().toISOString());
  return {sqlite,repository:pageActionRepository(db,{id:'staff',name:'Local test'},'12345',audit)};
}
test('Generated schema and real SQL reserve one action, save safe results and audit, and replay without posting twice', async () => {
  const {sqlite,repository}=database(); const request={action:'publish',requestId:crypto.randomUUID(),text:'PRIVATE_BODY_NOT_STORED'};let writes=0;
  const context={pageId:'12345',userId:'staff',version:'v25.0',token:'MOCK_TOKEN'};
  try {
    const deps={write:async()=>{writes++;return {id:'12345_99'};}};
    assert.equal((await runOutbound(context,request,repository,deps)).ok,true);
    assert.equal((await runOutbound(context,request,repository,deps)).repeated,true);assert.equal(writes,1);
    const row=sqlite.prepare('SELECT * FROM page_actions').get();assert.equal(row.status,'succeeded');assert.equal(JSON.parse(row.result).postId,'12345_99');
    const audit=sqlite.prepare('SELECT * FROM audit_log').all();assert.equal(audit.length,1);assert.equal(audit[0].action,'Đăng bài Page');assert.equal(JSON.stringify({row,audit}).includes(request.text),false);assert.equal(JSON.stringify({row,audit}).includes(context.token),false);
  } finally {sqlite.close();}
});
test('Database uniqueness and per-Page rate limiting hold for actual SQLite statements', async () => {
  const {sqlite,repository}=database();
  try {
    const identity={id:crypto.randomUUID(),kind:'publish',hash:'digest'};
    assert.equal(await repository.reserve(identity),true);assert.equal(await repository.reserve(identity),false);
    for(let i=0;i<8;i++)assert.equal(await repository.reserve({...identity,id:crypto.randomUUID()}),true);
    await assert.rejects(repository.reserve({...identity,id:crypto.randomUUID()}),e=>e.status===429);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM page_actions').get().count,9);
  } finally {sqlite.close();}
});
test('Applied migrations preserve existing grants and default new capabilities to zero', () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    for(const name of ['0000_cuddly_dazzler','0001_minor_stardust'])sqlite.exec(readFileSync(new URL(`../drizzle/${name}.sql`,import.meta.url),'utf8'));
    sqlite.exec("INSERT INTO users (id,name,username,salt,password_hash,owner,created) VALUES ('staff','Local','local','dummy','dummy',0,'now'); INSERT INTO pages (id,connection_id,name,tasks,selected,branch,status,last_sync) VALUES ('12345','fixture','Local','[]',0,'','available','now'); INSERT INTO page_access (user_id,page_id,role,updated) VALUES ('staff','12345','manager','now');");
    sqlite.exec(readFileSync(new URL('../drizzle/0002_remarkable_sumo.sql',import.meta.url),'utf8'));
    const grant=sqlite.prepare('SELECT * FROM page_access').get();assert.equal(grant.role,'manager');assert.equal(grant.can_publish,0);assert.equal(grant.can_message,0);
    sqlite.exec(readFileSync(new URL('../drizzle/0003_sleepy_scorpion.sql',import.meta.url),'utf8'));
    assert.deepEqual(sqlite.prepare('SELECT * FROM page_access').get(),grant);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM users').get().n,1);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM pages').get().n,1);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM post_drafts').get().n,0);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM page_signals').get().n,0);
  } finally {sqlite.close();}
});
