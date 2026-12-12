import React from 'react';
import {createRoot} from 'react-dom/client';
import {localDateTimeValue,scheduledAtUtc} from './time';
import './style.css';

type Account={user:{email:string,name?:string,avatar?:string}|null;admin?:boolean;slackConnected?:boolean};
type Item={id:string;to:string;sender:string;subject:string;status:string;scheduled_at:string};
type Sender={id:string;label:string};
const valid=(v:string)=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

function App(){
  const[account,setAccount]=React.useState<Account>();const[error,setError]=React.useState('');const[tab,setTab]=React.useState<'scheduled'|'sent'>('scheduled');const[items,setItems]=React.useState<Item[]>([]);const[total,setTotal]=React.useState(0);const[page,setPage]=React.useState(1);const[loading,setLoading]=React.useState(false);const[q,setQ]=React.useState('');const[leads,setLeads]=React.useState<string[]>([]);const[notice,setNotice]=React.useState('');
  React.useEffect(()=>{fetch('/auth/me').then(r=>r.json()).then(setAccount).catch(()=>setError('Could not load your account. Refresh to retry.'));},[]);
  const[senders,setSenders]=React.useState<Sender[]>([]);React.useEffect(()=>{if(!account?.user)return;fetch('/senders').then(r=>{if(!r.ok)throw Error('Could not load senders');return r.json()}).then(setSenders).catch(e=>setError(e.message));},[account]);
  const load=React.useCallback(()=>{if(!account?.user)return;setLoading(true);fetch(`/emails?status=${tab}&page=${page}&limit=8&q=${encodeURIComponent(q)}`).then(async r=>{if(!r.ok)throw Error('Could not load emails');return r.json();}).then(x=>{setItems(x.items);setTotal(x.total);}).catch(e=>setError(e.message)).finally(()=>setLoading(false));},[account,tab,page,q]);React.useEffect(()=>{load();},[load]);
  const upload=(file:File)=>{const reader=new FileReader();reader.onload=()=>{const unique=[...new Set(String(reader.result).split(/[\r\n,;]+/).map(x=>x.trim().toLowerCase()).filter(valid))];setLeads(unique);setNotice(`${unique.length} unique valid leads ready`);};reader.readAsText(file);};
  const schedule=async(e:React.FormEvent<HTMLFormElement>)=>{e.preventDefault();const data=new FormData(e.currentTarget);if(!leads.length){setNotice('Upload a CSV or TXT file with at least one valid email.');return;}const response=await fetch('/emails/bulk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sender:data.get('sender'),subject:data.get('subject'),text:data.get('body'),leads:leads.map(to=>({to})),startTime:scheduledAtUtc(String(data.get('startTime'))),delayMs:Number(data.get('delay'))*1000,hourlyLimit:Number(data.get('hourlyLimit'))})});if(!response.ok){setNotice((await response.json()).error||'Scheduling failed');return;}const result=await response.json();setNotice(`Campaign scheduled for ${result.count} leads`);e.currentTarget.reset();setLeads([]);load();};
  if(!account)return <div className="center">{error?<div className="card signin"><h1>EMBOX</h1><p className="error">{error}</p></div>:<div className="loader">Loading workspace…</div>}</div>;
  if(!account.user)return <div className="center"><div className="card signin"><div className="signin-brand"><img className="logo" src="/embox-mark.svg" alt=""/><span>EMBOX</span></div><h1>Reach every inbox.</h1><p className="muted">Schedule personalized outreach with confidence.</p><a className="button primary" href="/auth/google">Continue with Google</a></div></div>;
  const slack=account.slackConnected?<><span className="slack-status connected"><span className="status-dot"/>Slack connected</span><form action="/auth/slack/disconnect" method="post"><button className="button outline" type="submit">Disconnect</button></form></>:<><span className="slack-status">Slack not connected</span><a className="button outline" href="/auth/slack">Connect Slack</a></>;
  return <div className="shell">
    <header className="site-header"><div className="container header-inner">
      <div className="brand"><img className="logo small" src="/embox-mark.svg" alt=""/><span>EMBOX</span></div>
      <div className="header-actions"><div className="profile">{account.user.avatar?<img src={account.user.avatar} alt=""/>:<span className="avatar">{(account.user.name||account.user.email)[0].toUpperCase()}</span>}<span className="profile-copy"><b>{account.user.name||'Workspace owner'}</b><small>{account.user.email}</small></span></div><div className="slack-controls">{slack}</div>{account.admin&&<a className="button outline" href="/admin/queues/">Admin queues</a>}<form action="/auth/logout" method="post"><button className="button outline" type="submit">Logout</button></form></div>
    </div></header>
    <main className="container"><div className="intro"><h1>Your campaigns</h1><p className="muted">Create a campaign and track its delivery.</p></div>
      <section className="grid"><div className="card compose"><div className="section-title"><h2>Compose campaign</h2></div>
        <form onSubmit={schedule}><label>Lead list<div className="upload"><input type="file" accept=".csv,.txt" onChange={e=>e.target.files?.[0]&&upload(e.target.files[0])}/><strong>{leads.length?`${leads.length} valid leads ready`:'Choose a CSV or TXT file'}</strong><span>One email per line, or comma separated</span></div></label>
          <label>Sender<select name="sender" defaultValue="primary" required disabled={!senders.length}>{senders.map(sender=><option key={sender.id} value={sender.id}>{sender.label}</option>)}</select></label><label>Subject<input name="subject" required placeholder="A thoughtful subject line"/></label><label>Body<textarea name="body" required rows={6} placeholder="Write your message…"/></label>
          <div className="form-row"><label>Start time<input name="startTime" type="datetime-local" required defaultValue={localDateTimeValue(new Date(Date.now()+300000))}/></label><label>Delay (seconds)<input name="delay" type="number" min="0" defaultValue="1"/></label><label>Hourly limit<input name="hourlyLimit" type="number" min="1" defaultValue="100"/></label></div>{notice&&<p className="notice" role="status">{notice}</p>}<button className="button primary full">Schedule campaign</button>
        </form></div>
        <div className="card activity"><div className="section-title"><h2>Activity</h2><span className="count">{total}</span></div><div className="tabs" role="tablist" aria-label="Email status"><button type="button" role="tab" aria-selected={tab==='scheduled'} className={tab==='scheduled'?'active':''} onClick={()=>{setTab('scheduled');setPage(1)}}>Scheduled</button><button type="button" role="tab" aria-selected={tab==='sent'} className={tab==='sent'?'active':''} onClick={()=>{setTab('sent');setPage(1)}}>Sent</button></div><input className="search" aria-label="Search emails" placeholder="Search recipient or subject" value={q} onChange={e=>{setQ(e.target.value);setPage(1)}}/>{error&&<p className="error" role="alert">{error}</p>}
          {loading?<div className="state">Loading emails…</div>:!items.length?<div className="state"><b>No {tab} emails yet</b><span>Your activity will appear here.</span></div>:<div className="list">{items.map(item=><div className="email" key={item.id}><div className="email-main"><b>{item.subject}</b><span>{item.to}</span></div><div className="email-meta"><span className={`status ${item.status}`}>{item.status}</span><small>{new Date(item.scheduled_at).toLocaleString()}</small></div></div>)}</div>}
          <div className="pagination"><button className="button outline" type="button" disabled={page===1} onClick={()=>setPage(page-1)}>Previous</button><span>Page {page} of {Math.max(1,Math.ceil(total/8))}</span><button className="button outline" type="button" disabled={page>=Math.ceil(total/8)} onClick={()=>setPage(page+1)}>Next</button></div>
        </div></section>
    </main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);

