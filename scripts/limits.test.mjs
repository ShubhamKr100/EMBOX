import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {Redis} from 'ioredis';
import {admission} from '../shared/limits.ts';
import {encryptHook,decryptHook} from '../shared/slack.ts';

test('parallel admissions, spacing across hourly rollover, independent senders',{skip:process.env.LIVE_REDIS!=='1'},async()=>{
  const clients=Array.from({length:4},()=>new Redis({host:process.env.REDIS_HOST || '127.0.0.1',port:Number(process.env.REDIS_PORT || 6379),maxRetriesPerRequest:1}));
  const key=randomUUID();
  const admit=(i,delay,cap,k=key)=>clients[i%4].eval(admission,1,k,delay,cap);
  try {
    const burst=await Promise.all(Array.from({length:1000},(_,i)=>admit(i,0,7)));
    assert.equal(burst.filter(([wait])=>wait===0).length,7);
    assert.equal(burst.filter(([wait,,full])=>wait>0 && full===1).length,993);
    assert.equal((await admit(1,60000,1,key+'-other'))[0],0);
    const [sec,usec]=await clients[0].time();
    const now=sec*1000+Math.floor(usec/1000);
    await clients[0].hset(key,'hour',Math.floor(now/3600000)-1,'count',7,'last',now);
    const [wait,,full]=await admit(2,60000,7);
    assert.ok(wait>0 && wait<=60000);
    assert.equal(full,0);
    assert.equal((await admit(3,0,7))[0],0);
    assert.equal(await clients[0].hget(key,'count'),'1');
  } finally {
    await clients[0].del(key,key+'-other');
    await Promise.all(clients.map(c=>c.quit()));
  }
});
test('Slack credentials are randomized and authenticated per owner',()=>{
  process.env.SLACK_ENCRYPTION_KEY=randomBytes(32).toString('base64');
  const hook='https://hooks.slack.com/services/T/B/test';
  const encrypted=encryptHook('alice',hook);
  assert.notEqual(encrypted,encryptHook('alice',hook));
  assert.equal(decryptHook('alice',encrypted),hook);
  assert.throws(()=>decryptHook('bob',encrypted));
  assert.throws(()=>encryptHook('alice','https://example.org/'));
});
