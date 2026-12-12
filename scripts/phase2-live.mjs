// Dedicated migrated test DB + Redis only. Intentionally no deliverable sender aliases.
import {db} from '../shared/db.ts';
import {Redis} from 'ioredis';
import {Queue} from 'bullmq';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID,randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {setTimeout as pause} from 'node:timers/promises';

const run=randomUUID();
const port=Number(process.env.SMOKE_PORT || 3101);
const base='http://127.0.0.1:'+port;
const connection={host:process.env.REDIS_HOST || '127.0.0.1',port:Number(process.env.REDIS_PORT || 6379)};
const redis=new Redis({...connection,maxRetriesPerRequest:1});
const queue=new Queue('reach-emails',{connection});
const children=[];
function start(app) {
  const preload=app==='api'?['--import','./scripts/fixtures/slack-exchange.mjs']:[];
  const child=spawn(process.execPath,[...preload,'apps/'+app+'/src/index.ts'],{windowsHide:true,stdio:'inherit',
    env:{...process.env,PORT:String(port),APP_ORIGIN:base,SESSION_SECRET:run,
      GOOGLE_CLIENT_ID:'test',GOOGLE_CLIENT_SECRET:'test',SLACK_CLIENT_ID:'test',SLACK_CLIENT_SECRET:'test',
      SLACK_ENCRYPTION_KEY:randomBytes(32).toString('base64'),ADMIN_EMAILS:'admin@example.test',
      SENDER_ACCOUNTS:'{"test":{"user":"unused@ethereal.email","pass":"unused"}}',
      WORKER_CONCURRENCY:'8',MAX_EMAILS_PER_HOUR_PER_SENDER:'1',MIN_SEND_DELAY_MS:'0'}});
  children.push(child);
}
async function until(check) {
  const end=Date.now()+90000;
  do {
    if(children.some(p=>p.exitCode!==null)) throw Error('Test process exited');
    if(await check()) return;
    await pause(250);
  } while(Date.now()<end);
  throw Error('Timed out: '+check.name);
}
const get=(path,cookie='')=>fetch(base+path,{headers:{cookie},redirect:'manual'});
async function sessionFor(email) {
  const login=await get('/auth/google');
  assert.equal(login.status,302);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const state=new URL(login.headers.get('location')).searchParams.get('state');
  // Supply a local verified-identity fixture in the actual session store, not a test HTTP route.
  const {rows}=await db.query('SELECT sid FROM oauth_states WHERE state=$1',[state]);
  await db.query("UPDATE session SET sess=(sess::jsonb || jsonb_build_object('user',$2::jsonb))::json WHERE sid=$1",
    [rows[0].sid,JSON.stringify({id:email,email})]);
  return cookie;
}
try {
  start('api');
  await until(async function apiReady(){try{return (await get('/auth/me')).ok;}catch{return false;}});
  const ordinary=await sessionFor('ordinary@example.test');
  const admin=await sessionFor('admin@example.test');
  for(const path of ['/admin/queues/','/admin/queues/api/queues']) {
    assert.equal((await get(path)).status,401);
    assert.equal((await get(path,ordinary)).status,403);
    assert.equal((await get(path,admin)).status,200);
  }
  const connect=await get('/auth/slack',ordinary);
  const state=new URL(connect.headers.get('location')).searchParams.get('state');
  assert.equal((await get('/auth/slack/callback?code=x&state='+state,admin)).status,400);
  assert.equal((await get('/auth/slack/callback?code=x&state=invalid',ordinary)).status,400);
  const complete='/auth/slack/callback?code=fixture-code&state='+state;
  assert.equal((await get(complete,ordinary)).status,303);
  assert.equal((await get(complete,ordinary)).status,400);
  const me=await (await get('/auth/me',ordinary)).json();
  assert.deepEqual(me,{user:{email:'ordinary@example.test'},admin:false,slackConnected:true});
  const unlink=origin=>fetch(base+'/auth/slack/disconnect',{method:'POST',redirect:'manual',headers:{cookie:ordinary,origin}});
  assert.equal((await unlink('https://other.invalid')).status,403);
  assert.equal((await unlink(base)).status,303);
  assert.equal((await (await get('/auth/me',ordinary)).json()).slackConnected,false);
  const post=cookie=>fetch(base+'/emails',{method:'POST',headers:{cookie,'Content-Type':'application/json','Idempotency-Key':run},
    body:JSON.stringify({sender:'test',to:'check@example.test',subject:'Ownership',text:'test',scheduledAt:'2099-01-01T00:00:00Z'})});
  const email=await (await post(ordinary)).json();
  assert.equal((await get('/emails/'+email.id,admin)).status,404);
  assert.equal((await get('/emails/'+email.id,ordinary)).status,200);
  assert.notEqual((await (await post(admin)).json()).id,email.id);
  console.log('PASS: persistent login sessions, OAuth state rejection, owner isolation and admin-only live dashboard');

  const [seconds]=await redis.time();
  const hour=Math.floor(seconds/3600);
  assert.ok((hour+1)*3600-seconds>100,'Retry just after UTC hourly rollover');
  await redis.hset('reach:sender:'+run,'hour',hour,'count',1,'last',seconds*1000);
  await redis.expire('reach:sender:'+run,7200);
  // Invalid ciphertext ensures the alert failure path cannot post to Slack.
  await db.query('INSERT INTO slack_connections VALUES ($1,$2)',[run,'invalid-test-ciphertext']);
  await db.query(`INSERT INTO emails(owner,request_key,payload,scheduled_at)
    SELECT $1,i::text,jsonb_build_object('sender',$1::text),now() FROM generate_series(1,1000) i`,[run]);
  start('worker');start('worker');
  await until(async function allDeferred(){
    const {rows}=await db.query("SELECT count(*) FROM emails WHERE owner=$1 AND scheduled_at>now() AND status='scheduled' AND attempts=0",[run]);
    return Number(rows[0].count)===1000;
  });
  await until(async function alertFailedIndependently(){
    const {rows}=await db.query('SELECT status FROM rate_alerts WHERE owner=$1',[run]);
    return rows.length===1 && rows[0].status==='failed';
  });
  const {rows}=await db.query('SELECT id FROM emails WHERE owner=$1',[run]);
  assert.equal(await queue.getJobState(rows[0].id),'delayed');
  console.log('PASS: two workers deferred 1,000 jobs, zero SMTP claims, one deduplicated failed alert');
} finally {
  await Promise.all(children.filter(p=>p.exitCode===null && p.signalCode===null).map(async p=>{
    const stopped=once(p,'exit');p.kill();await stopped;
  }));
  await queue.close();await redis.quit();await db.end();
}
