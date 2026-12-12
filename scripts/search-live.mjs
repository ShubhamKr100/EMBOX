// Dedicated API process, disposable session identities, no deliveries or Slack calls.
import assert from 'node:assert/strict';
import {randomBytes, randomUUID, createHmac} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import {db} from '../shared/db.ts';

const base = process.env.ELASTICSEARCH_URL;
if (new URL(base).hostname !== '127.0.0.1') throw Error('LocalElasticsearchRequired');
const index = base + '/' + encodeURIComponent(process.env.ELASTICSEARCH_INDEX || 'reach-emails');
const origin = 'http://127.0.0.1:3197';
const secret = randomBytes(32).toString('hex');
const users = [0,1].map(()=>({id:randomUUID(),sid:randomUUID()}));
const docs = [];
const api = spawn(process.execPath,['apps/api/src/index.ts'],{
  env:{...process.env,APP_ORIGIN:origin,PORT:'3197',SESSION_SECRET:secret},stdio:'ignore'
});
const stopped = once(api,'exit');
async function list(user,status,q) {
  const signature=createHmac('sha256',secret).update(user.sid).digest('base64').replace(/=+$/,'');
  return fetch(origin+'/emails?'+new URLSearchParams({status,q}),{
    headers:{cookie:'reach.sid='+encodeURIComponent('s:'+user.sid+'.'+signature)}
  });
}
try {
  for (const user of users) {
    await db.query(`INSERT INTO "session"(sid,sess,expire) VALUES ($1,$2,now()+interval '5 minutes')`,
      [user.sid,{cookie:{maxAge:300000},user:{id:user.id,email:'test@example.invalid'}}]);
  }
  let ready=false;
  for (let i=0;i<90 && !ready;i++) {
    if(api.exitCode!==null) throw Error('TestApiExited');
    try {ready=(await list(users[0],'scheduled','')).headers.get('x-search-backend')==='elasticsearch';} catch {}
    if(!ready) await pause(1000);
  }
  assert.ok(ready,'Elasticsearch backend did not become ready');
  assert.equal((await fetch(origin+'/emails')).status,401);
  const existing=await db.query("SELECT id,owner,status,payload->>'to' AS to,payload->>'subject' AS subject FROM emails");
  for(let i=0;i<existing.rows.length;i+=100) {
    const batch=existing.rows.slice(i,i+100);
    const response=await fetch(index+'/_mget?_source_includes=owner,status,to,subject',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({ids:batch.map(row=>row.id)})});
    assert.ok(response.ok,'Backfill lookup failed');
    const indexed=(await response.json()).docs;
    assert.ok(batch.every((row,j)=>indexed[j]?.found && indexed[j]._id===row.id &&
      ['owner','status','to','subject'].every(key=>indexed[j]._source[key]===row[key])), 'Backfill incomplete or stale');
  }
  console.log('Verified existing email IDs in Elasticsearch:',existing.rowCount);
  const subject='searchcheck'+randomBytes(8).toString('hex'), to=subject+'@example.invalid';
  for(const user of users) for(const status of ['scheduled','sent']) {
    const doc={id:randomUUID(),owner:user.id,subject,to,status,scheduled_at:new Date().toISOString()};
    docs.push(doc);
    const response=await fetch(index+'/_create/'+doc.id+'?refresh=wait_for',{method:'PUT',
      headers:{'content-type':'application/json'},body:JSON.stringify(doc)});
    assert.ok(response.ok,'Test document creation failed');
  }
  for(const doc of docs) for(const query of [subject,to]) {
    const response=await list(users.find(user=>user.id===doc.owner),doc.status,query);
    assert.equal(response.headers.get('x-search-backend'),'elasticsearch');
    const data=await response.json();
    assert.ok(data.total===1 && data.items.length===1 && data.items[0].id===doc.id,'Unexpected scoped result');
  }
  console.log('Passed eight signed-in searches with Elasticsearch-only fixtures; anonymous request rejected.');
} finally {
  api.kill(); await stopped;
  try {
    for(const doc of docs) await fetch(index+'/_doc/'+doc.id,{method:'DELETE'});
    await db.query('DELETE FROM "session" WHERE sid=ANY($1::text[])',[users.map(user=>user.sid)]);
  } finally {await db.end();}
}
