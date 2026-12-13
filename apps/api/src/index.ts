import express from 'express';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import type {ErrorRequestHandler} from 'express';
import {z} from 'zod';
import {db} from '../../../shared/db.ts';
import {senders} from '../../../shared/senders.ts';
import {setting} from '../../../shared/limits.ts';
import {indexExistingEmails,searchEmails} from '../../../shared/search.ts';
import {accounts} from './accounts.ts';

const emailPayload=z.object({sender:z.string().max(100),to:z.string().email().max(254),subject:z.string().min(1).max(998).regex(/^[^\r\n]+$/),text:z.string().min(1).max(60000),scheduledAt:z.string().datetime({offset:true}).transform(value=>new Date(value).toISOString())}).strict();
const bulkPayload=z.object({sender:z.string().max(100),subject:z.string().min(1).max(998).regex(/^[^\r\n]+$/),text:z.string().min(1).max(60000),leads:z.array(z.object({to:z.string().email().max(254)}).strict()).min(1).max(10000),startTime:z.string().datetime({offset:true}).transform(value=>new Date(value).toISOString()),delayMs:z.number().int().min(0).max(2147483647).default(0),hourlyLimit:z.number().int().min(1).max(2147483647).optional()}).strict();
const app=express(); accounts(app); app.use(express.json({limit:'2mb'}));
const ownerOf=(req:express.Request)=>req.session?.user?.id||'';
app.get('/senders',(req,res)=>{
  if (!req.session?.user) {res.sendStatus(401);return;}
  res.set('Cache-Control','no-store').json([...senders.keys()].map(id=>({id,label:id})));
});
app.post('/emails',async(req,res)=>{
  const key=req.get('Idempotency-Key'),parsed=emailPayload.safeParse(req.body);
  if(!key||key.length>200||!parsed.success||!senders.has(parsed.data.sender)){res.status(400).json({error:'Invalid schedule, sender or Idempotency-Key'});return;}
  const data=parsed.data,result=await db.query(`INSERT INTO emails(request_key,payload,scheduled_at,owner) VALUES($1,$2,$3,$4) ON CONFLICT(owner,request_key) DO UPDATE SET request_key=excluded.request_key WHERE emails.payload=excluded.payload RETURNING id,status`,[key,data,data.scheduledAt,ownerOf(req)]);
  if(!result.rowCount){res.status(409).json({error:'Key already used with different content'});return;} res.status(202).json(result.rows[0]);
});
app.post('/emails/bulk',async(req,res)=>{
  const user=req.session?.user,parsed=bulkPayload.safeParse(req.body); if(!user){res.sendStatus(401);return;}
  if(!parsed.success||!senders.has(parsed.data.sender)){res.status(400).json({error:'Invalid campaign, sender or leads',issues:parsed.error?.issues});return;}
  const data=parsed.data,cap=Math.min(data.hourlyLimit||setting('MAX_EMAILS_PER_HOUR_PER_SENDER',100,1),setting('MAX_EMAILS_PER_HOUR_PER_SENDER',100,1)),campaignId=randomUUID(),client=await db.connect();
  try {await client.query('BEGIN'); for(const [i,lead] of data.leads.entries()){const at=new Date(new Date(data.startTime).getTime()+i*data.delayMs).toISOString(),payload={sender:data.sender,to:lead.to,subject:data.subject,text:data.text,scheduledAt:at}; await client.query('INSERT INTO emails(request_key,payload,scheduled_at,owner,campaign_id,campaign_delay_ms,campaign_hourly_limit) VALUES($1,$2,$3,$4,$5,$6,$7)',[`${campaignId}:${i}`,payload,at,user.id,campaignId,Math.max(data.delayMs,setting('MIN_SEND_DELAY_MS',1000,0)),cap]);} await client.query('COMMIT');} catch(error){await client.query('ROLLBACK');throw error;} finally{client.release();}
  res.status(202).json({campaignId,count:data.leads.length,scheduledAt:data.startTime});
});
app.get('/emails',async(req,res)=>{
  const user=req.session?.user;if(!user){res.sendStatus(401);return;} const page=Math.max(1,Number(req.query.page)||1),limit=Math.min(100,Math.max(1,Number(req.query.limit)||20)),offset=(page-1)*limit,status=typeof req.query.status==='string'&&['scheduled','sent','failed','review','sending'].includes(req.query.status)?req.query.status:undefined,q=typeof req.query.q==='string'?req.query.q.trim():'';
  const indexed=await searchEmails(user.id,q,status,limit,offset); if(indexed){res.set('X-Search-Backend','elasticsearch').json({items:indexed.items,total:indexed.total,page,limit});return;}
  const result=await db.query(`SELECT id,owner,payload->>'to' AS to,payload->>'sender' AS sender,payload->>'subject' AS subject,payload->>'text' AS text,status,scheduled_at::text,detail FROM emails WHERE owner=$1 AND ($2::text IS NULL OR status=$2) AND ($3='' OR payload::text ILIKE '%'||$3||'%') ORDER BY scheduled_at DESC,id DESC LIMIT $4 OFFSET $5`,[user.id,status,q,limit,offset]);
  const total=await db.query(`SELECT count(*)::int AS total FROM emails WHERE owner=$1 AND ($2::text IS NULL OR status=$2) AND ($3='' OR payload::text ILIKE '%'||$3||'%')`,[user.id,status,q]);
  res.set('X-Search-Backend','postgresql').json({items:result.rows,total:total.rows[0].total,page,limit});
});
app.get('/emails/:id',async(req,res)=>{if(!z.string().uuid().safeParse(req.params.id).success){res.sendStatus(400);return;}const result=await db.query('SELECT id,status,scheduled_at,attempts,message_id,detail FROM emails WHERE id=$1 AND owner=$2',[req.params.id,ownerOf(req)]);if(result.rowCount)res.json(result.rows[0]);else res.sendStatus(404);});
const handleError:ErrorRequestHandler=(err,_req,res,_next)=>res.sendStatus(err.status===400||err.status===413?err.status:500);
app.use(express.static(fileURLToPath(new URL('../../web/dist/',import.meta.url))));app.use(handleError);void indexExistingEmails().catch(()=>{});app.listen(Number(process.env.PORT||3000),process.env.HOST||'127.0.0.1');
