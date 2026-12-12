import {db} from './db.ts';
import {setTimeout as pause} from 'node:timers/promises';

const base = process.env.ELASTICSEARCH_URL?.replace(/\/$/, '');
const index = encodeURIComponent(process.env.ELASTICSEARCH_INDEX || 'reach-emails');
let ready = false;

async function request(path:string, init:RequestInit = {}) {
  return fetch(base + '/' + index + path, {
    headers:{'content-type':'application/json'}, signal:AbortSignal.timeout(10000), ...init
  });
}

async function ensureIndex() {
  const response = await request('', {method:'PUT', body:JSON.stringify({
    settings:{number_of_replicas:0},
    mappings:{properties:{
      id:{type:'keyword'}, owner:{type:'keyword'}, status:{type:'keyword'},
      to:{type:'keyword',normalizer:'lowercase'}, scheduled_at:{type:'date'},
      subject:{type:'text'}, text:{type:'text'}, sender:{type:'text'}
    }}
  })});
  if (!response.ok && (await response.json()).error?.type !== 'resource_already_exists_exception')
    throw Error('IndexUnavailable');
}

async function syncBatch() {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const batch = await client.query(`SELECT p.id,e.owner,e.status,e.scheduled_at,
      e.payload->>'to' AS to,e.payload->>'sender' AS sender,e.payload->>'subject' AS subject,
      e.payload->>'text' AS text,e.detail FROM email_index_pending p LEFT JOIN emails e ON e.id=p.id
      ORDER BY p.id LIMIT 100 FOR UPDATE OF p`);
    if (batch.rowCount) {
      const lines = batch.rows.flatMap(row => row.owner === null
        ? [JSON.stringify({delete:{_id:row.id}})]
        : [JSON.stringify({index:{_id:row.id}}), JSON.stringify(row)]);
      const result = await request('/_bulk?refresh=wait_for', {method:'POST',
        headers:{'content-type':'application/x-ndjson'}, body:lines.join('\n')+'\n'});
      if (!result.ok || (await result.json()).errors) throw Error('IndexWriteFailed');
      await client.query('DELETE FROM email_index_pending WHERE id=ANY($1::uuid[])',[batch.rows.map(row=>row.id)]);
    }
    await client.query('COMMIT');
    return batch.rowCount || 0;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {client.release();}
}

export async function indexExistingEmails() {
  if (!base) return;
  for (;;) {
    try {
      await ensureIndex();
      await db.query('INSERT INTO email_index_pending SELECT id FROM emails ON CONFLICT DO NOTHING');
      for (;;) {
        if (!(await syncBatch())) {ready=true; await pause(1000);}
      }
    } catch {
      ready=false;
      console.warn('Email indexing unavailable; retrying');
      await pause(5000);
    }
  }
}

export async function searchEmails(owner:string,query:string,status:string|undefined,limit:number,offset:number) {
  if (!ready || !owner) return null;
  const filter:object[]=[{term:{owner}}];
  if (status) filter.push({term:{status}});
  const must=query ? [{bool:{minimum_should_match:1,should:[
    {term:{to:query.toLowerCase()}},{multi_match:{query,operator:'and',fields:['subject','text','sender']}}
  ]}}] : [];
  try {
    const response=await request('/_search',{method:'POST',body:JSON.stringify({
      from:offset,size:limit,track_total_hits:true,query:{bool:{filter,must}},
      sort:[{scheduled_at:'desc'},{id:'desc'}]
    })});
    if (!response.ok) return null;
    const data=await response.json();
    if (data.timed_out || data._shards.failed) return null;
    const items=data.hits.hits.map((hit:{_source:{owner:string,status:string}})=>hit._source);
    if (!items.every((item:{owner:string,status:string})=>item.owner===owner && (!status || item.status===status))) return null;
    return {items,total:data.hits.total.value};
  } catch {return null;}
}
