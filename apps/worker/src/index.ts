import { Queue, Worker, DelayedError } from 'bullmq';
import { admissionWithCampaign,setting } from '../../../shared/limits.ts';
import { deliverAlerts } from './alerts.ts';
import nodemailer from 'nodemailer';
import { Redis } from 'ioredis';
import type { QueryResult } from 'pg';
import { setTimeout as pause } from 'node:timers/promises';
import { db } from '../../../shared/db.ts';
import { senders } from '../../../shared/senders.ts';

const connection = {host:process.env.REDIS_HOST || '127.0.0.1', port:Number(process.env.REDIS_PORT || 6379)};
const name = 'reach-emails';
const queue = new Queue(name,{connection});
const limiter=new Redis({...connection,maxRetriesPerRequest:1});
limiter.on('error',()=>console.error('Sender limiter unavailable'));
const interval=setting('MIN_SEND_DELAY_MS',1000,0);
const cap=setting('MAX_EMAILS_PER_HOUR_PER_SENDER',100,1);
const worker = new Worker(name, async (job,token) => {
  const id = job.data.id;
  const due=await db.query("SELECT payload->>'sender' AS sender,owner,campaign_id,campaign_delay_ms,campaign_hourly_limit FROM emails WHERE id=$1 AND status='scheduled' AND scheduled_at<=now()",[id]);
  if (!due.rowCount) return;
  const {sender:alias,owner,campaign_id:campaignId,campaign_delay_ms:campaignDelay,campaign_hourly_limit:campaignCap}=due.rows[0];
  const mailbox=senders.get(alias)?.user.toLowerCase() || alias;
  const effectiveDelay=Math.max(interval,Number(campaignDelay||0));
  const effectiveCap=Math.min(cap,Number(campaignCap||cap));
  const campaignKey='reach:campaign:'+(campaignId||id);
  const [wait,hour,capped]=await limiter.eval(admissionWithCampaign,2,'reach:sender:'+mailbox,campaignKey,interval,cap,effectiveDelay,effectiveCap) as number[];
  if (wait>0) {
    // Persist the new due time and notification before releasing the BullMQ lock.
    const deferred=await db.query(`WITH deferred AS (
      UPDATE emails SET scheduled_at=clock_timestamp()+$2::bigint*interval '1 millisecond'
      WHERE id=$1 AND status='scheduled' RETURNING scheduled_at
    ), alert AS (
      INSERT INTO rate_alerts(owner,sender,hour)
      SELECT $3,$4,$5 FROM deferred WHERE $6 AND EXISTS(SELECT 1 FROM slack_connections WHERE owner=$3)
      ON CONFLICT DO NOTHING
    ) SELECT scheduled_at FROM deferred`,[id,wait,owner,mailbox,hour,!!capped]);
    if (!deferred.rowCount) return;
    await job.moveToDelayed(deferred.rows[0].scheduled_at.getTime(),token);
    throw new DelayedError();
  }
  const claim = await db.query(`UPDATE emails SET status='sending', claimed_at=now(), attempts=attempts+1
    WHERE id=$1 AND status='scheduled' AND scheduled_at<=now() RETURNING payload`,[id]);
  if (!claim.rowCount) return;
  const {sender,to,subject,text} = claim.rows[0].payload;
  const auth = senders.get(sender);
  if (!auth) {
    await db.query("UPDATE emails SET status='failed', detail='Sender not configured' WHERE id=$1",[id]);
    return;
  }
  const smtp = nodemailer.createTransport({host:'smtp.ethereal.email', port:587, secure:false,
    requireTLS:true, auth, connectionTimeout:15000, greetingTimeout:15000, socketTimeout:30000});
  const messageId = '<' + id + '@reach.local>';
  try {
    await smtp.sendMail({from:auth.user,to,subject,text,messageId});
  } catch (error) {
    const code = (error as {responseCode?:number}).responseCode;
    const rejected = typeof code === 'number' && code >= 400 && code <= 599;
    await db.query('UPDATE emails SET status=$2,detail=$3 WHERE id=$1',[id,
      rejected ? 'failed' : 'review', rejected ? 'SMTP rejected: '+code : 'SMTP acceptance unknown']);
    return;
  }
  await db.query("UPDATE emails SET status='sent',message_id=$2,detail=NULL WHERE id=$1",[id,messageId]);
},{connection,concurrency:setting('WORKER_CONCURRENCY',4,1)});
void deliverAlerts();
worker.on('error',()=>console.error('Worker connection error'));
queue.on('error',()=>console.error('Queue connection error'));
worker.on('failed',job=>console.error('Processing interrupted:',job?.id));

async function reconcile() {
  await db.query(`UPDATE emails SET status='review', detail='Send claim expired; inspect Ethereal before any resend'
    WHERE status='sending' AND claimed_at < now()-interval '2 minutes'`);
  let cursor: string | null = null;
  let dueCursor: string | null = null;
  for (;;) {
    const batch: QueryResult<{id:string; due:string; delay:number}> = await db.query(`SELECT id, scheduled_at::text AS due,
      greatest(0,extract(epoch from (scheduled_at-now()))*1000)::float8 AS delay FROM emails
      WHERE status='scheduled' AND ($1::uuid IS NULL OR (scheduled_at,id)>($2::timestamptz,$1::uuid))
      ORDER BY scheduled_at,id LIMIT 200`,[cursor,dueCursor]);
    for (const row of batch.rows) {
      await queue.add('deliver',{id:row.id},{jobId:row.id,delay:Math.ceil(row.delay),
        removeOnComplete:true,removeOnFail:true});
      cursor = row.id;
      dueCursor = row.due;
    }
    if (batch.rows.length < 200) return;
  }
}
for (;;) {
  try { await reconcile(); } catch { console.error('Recovery sweep interrupted; retrying'); }
  await pause(2000);
}
