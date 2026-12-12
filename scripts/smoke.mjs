import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { Queue } from 'bullmq';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const stub=process.argv.includes('--record-only');
const scratch=stub ? await mkdtemp(join(tmpdir(),'reach-smoke-')) : '';
const record=join(scratch,'calls');

const children = new Set();
const port = Number(process.env.SMOKE_PORT || 3101);
const base = 'http://127.0.0.1:'+port+'/emails';
const queue = new Queue('reach-emails',{connection:{host:process.env.REDIS_HOST || '127.0.0.1',
  port:Number(process.env.REDIS_PORT || 6379),maxRetriesPerRequest:1}});
function start(app) {
  const preload=stub && app==='worker'?['--import','./scripts/fixtures/record-mail.mjs']:[];
  const child = spawn(process.execPath,[...preload,'apps/'+app+'/src/index.ts'],{
    env:{...process.env,PORT:String(port),MAIL_RECORD:record},stdio:'inherit',windowsHide:true});
  children.add(child);
  child.once('exit',()=>children.delete(child));
  return child;
}
async function stop(child) {
  if (!children.has(child)) return;
  const exited = once(child,'exit');
  child.kill();
  await exited;
}
async function until(check, timeout) {
  const deadline = Date.now()+timeout;
  do {
    const value = await check();
    if (value) return value;
    await pause(250);
  } while (Date.now()<deadline);
  throw Error('Timed out waiting for '+check.name);
}
try {
  const api = start('api');
  await until(async function apiReady() {
    if (!children.has(api)) throw Error('Smoke API exited');
    try { return (await fetch(base+'/invalid')).status===400; } catch { return false; }
  },10000);
  const worker = start('worker');
  const key = randomUUID();
  const data = {sender:Object.keys(JSON.parse(process.env.SENDER_ACCOUNTS))[0],
    to:'smoke@example.test',subject:'EMBOX smoke '+key,text:'Restart delivery check',
    scheduledAt:new Date(Date.now()+20000).toISOString()};
  const post = body => fetch(base,{method:'POST',headers:{'Content-Type':'application/json',
    'Idempotency-Key':key},body:JSON.stringify(body)});
  const responses = await Promise.all([post(data),post(data)]);
  for (const res of responses) assert.equal(res.status,202);
  const [first,second] = await Promise.all(responses.map(r=>r.json()));
  assert.equal(first.id,second.id);
  assert.equal((await post({...data,text:'different'})).status,409);
  await until(async function delayed() {return await queue.getJobState(first.id)==='delayed';},12000);
  await stop(worker);
  await pause(Math.max(0,Date.parse(data.scheduledAt)-Date.now()+200));
  const status = async () => (await fetch(base+'/'+first.id)).json();
  assert.equal((await status()).attempts,0);
  start('worker');
  start('worker');
  await until(async function delivered() {
    const row = await status();
    if (['review','failed'].includes(row.status)) throw Error(row.detail);
    return row.status==='sent';
  },90000);
  const row = await status();
  assert.equal(row.attempts,1);
  assert.equal(row.message_id,'<'+first.id+'@reach.local>');
  if (stub) assert.deepEqual((await readFile(record,'utf8')).trim().split('\n'),[row.message_id]);
  console.log('PASS: delayed job survived downtime; one send claim and '+(stub?'one recorded call (no SMTP)':'SMTP acceptance'),first.id);
} finally {
  await Promise.all([...children].map(stop));
  await queue.close();
  if (scratch) await rm(scratch,{recursive:true});
}
