import { db } from '../../../shared/db.ts';
import { decryptHook } from '../../../shared/slack.ts';
import {setTimeout as pause} from 'node:timers/promises';

export async function deliverAlerts() {
  for (;;) {
    try {
      const result=await db.query(`WITH candidate AS (
        SELECT owner,sender,hour FROM rate_alerts WHERE status='pending'
        ORDER BY hour LIMIT 1 FOR UPDATE SKIP LOCKED)
        UPDATE rate_alerts a SET status='dispatching' FROM candidate c
        WHERE (a.owner,a.sender,a.hour)=(c.owner,c.sender,c.hour)
        RETURNING a.*, (SELECT hook FROM slack_connections WHERE owner=a.owner) AS hook`);
      const alert=result.rows[0];
      if (alert) {
        let status='disconnected';
        if (alert.hook) {
          try {
            const response=await fetch(decryptHook(alert.owner,alert.hook),{method:'POST',redirect:'error',
              signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json'},
              body:JSON.stringify({text:'Hourly send limit reached for '+alert.sender+' ('+new Date(Number(alert.hour)*3600000).toISOString()+'). Messages remain scheduled.'})});
            status=response.ok?'sent':'failed';
          } catch { status='failed'; }
        }
        await db.query('UPDATE rate_alerts SET status=$4 WHERE owner=$1 AND sender=$2 AND hour=$3',
          [alert.owner,alert.sender,alert.hour,status]);
        continue;
      }
    } catch { console.error('Alert dispatcher unavailable'); }
    await pause(2000);
  }
}
