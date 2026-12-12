import {randomBytes} from 'node:crypto';
import type {Express,Request,Response,NextFunction} from 'express';
import session from 'express-session';
import pgStore from 'connect-pg-simple';
import {OAuth2Client} from 'google-auth-library';
import {createBullBoard} from '@bull-board/api';
import {BullMQAdapter} from '@bull-board/api/bullMQAdapter';
import {ExpressAdapter} from '@bull-board/express';
import {Queue} from 'bullmq';
import {db} from '../../../shared/db.ts';
import {encryptHook} from '../../../shared/slack.ts';

declare module 'express-session' {
  interface SessionData { oauthStarted?:boolean; user?:{id:string; email:string; name?:string; avatar?:string}; }
}
const origin=new URL(process.env.APP_ORIGIN || 'http://localhost:3000').origin;
const callback=(provider:string)=>origin+'/auth/'+provider+'/callback';
const safeErrorName=(error:unknown)=>error instanceof Error && /^[A-Za-z0-9_$.-]+$/.test(error.name) ? error.name : 'UnknownError';
const oauthFailure=(step:string,error='OAuthError')=>console.warn(`[oauth] step=${step} error=${error}`);
function google() {
  return new OAuth2Client(process.env.GOOGLE_CLIENT_ID,process.env.GOOGLE_CLIENT_SECRET,callback('google'));
}
export function isAdmin(email?:string) {
  return !!email && (process.env.ADMIN_EMAILS || '').split(',').some(s=>s.trim().toLowerCase()===email.toLowerCase());
}
export function adminOnly(req:Request,res:Response,next:NextFunction) {
  if (!req.session?.user) {res.sendStatus(401);return;}
  if (!isAdmin(req.session.user.email)) {res.sendStatus(403);return;}
  next();
}
export function accounts(app:Express) {
  const secret=process.env.SESSION_SECRET;
  if (secret) {
    if (secret.length<32) throw Error('SESSION_SECRET requires at least 32 characters');
    if (origin.startsWith('https:')) app.set('trust proxy',1);
    const Store=pgStore(session);
    app.use(session({name:'reach.sid',secret,store:new Store({pool:db}),resave:false,saveUninitialized:false,
      proxy:origin.startsWith('https:'),cookie:{httpOnly:true,sameSite:'lax',secure:origin.startsWith('https:'),maxAge:86400000}}));
  }
  app.use('/auth',(_req,res,next)=>{res.set('Cache-Control','no-store');res.set('Referrer-Policy','no-referrer');next();});
  app.get('/auth/me',async(req,res)=>{
    const user=req.session?.user;
    if (!user) {res.json({user:null});return;}
    const result=await db.query('SELECT 1 FROM slack_connections WHERE owner=$1',[user.id]);
    res.json({user:{email:user.email,name:user.name,avatar:user.avatar},admin:isAdmin(user.email),slackConnected:!!result.rowCount});
  });
  app.post(['/auth/logout','/auth/slack/disconnect'],async(req,res)=>{
    if (!req.session?.user) {res.sendStatus(401);return;}
    if (req.get('origin')!==origin) {res.sendStatus(403);return;}
    if (req.path.endsWith('/disconnect')) {
      await db.query('DELETE FROM slack_connections WHERE owner=$1',[req.session.user.id]);
    } else {
      await new Promise<void>((resolve,reject)=>req.session.destroy(e=>e?reject(e):resolve()));
      res.clearCookie('reach.sid');
    }
    res.redirect(303,origin);
  });
  for (const provider of ['google','slack']) {
    const slack=provider==='slack';
    app.get('/auth/'+provider,async(req,res)=>{
      if (slack && !req.session?.user) {res.sendStatus(401);return;}
      const configured=slack ? process.env.SLACK_CLIENT_ID && process.env.SLACK_CLIENT_SECRET && process.env.SLACK_ENCRYPTION_KEY :
        process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET;
      if (!configured || !req.session) {res.status(503).send('OAuth not configured');return;}
      const state=randomBytes(32).toString('hex');
      await db.query("DELETE FROM oauth_states WHERE expires<=now()");
      await db.query("INSERT INTO oauth_states VALUES ($1,$2,$3,now()+interval '10 minutes')",[state,req.sessionID,provider]);
      req.session.oauthStarted=true;
      await new Promise<void>((resolve,reject)=>req.session!.save(error=>error?reject(error):resolve()));
      if (!slack) {res.redirect(google().generateAuthUrl({scope:['openid','email'],state}));return;}
      const params=new URLSearchParams({client_id:process.env.SLACK_CLIENT_ID!,scope:'incoming-webhook',redirect_uri:callback(provider),state});
      res.redirect('https://slack.com/oauth/v2/authorize?'+params);
    });
    app.get('/auth/'+provider+'/callback',async(req,res)=>{
      const {code,state}=req.query;
      if (!req.session) {oauthFailure(provider+'-callback-session','MissingSession');res.sendStatus(400);return;}
      if (typeof state!=='string') {oauthFailure(provider+'-callback-state','MissingState');res.sendStatus(400);return;}
      if (typeof code!=='string') {oauthFailure(provider+'-callback-code','MissingCode');res.sendStatus(400);return;}
      if (slack && !req.session.user) {oauthFailure('slack-callback-user','MissingAuthenticatedUser');res.sendStatus(400);return;}
      const checks=await db.query(`SELECT
        EXISTS(SELECT 1 FROM oauth_states WHERE state=$1) AS present,
        EXISTS(SELECT 1 FROM oauth_states WHERE state=$1 AND provider=$2) AS provider_matches,
        EXISTS(SELECT 1 FROM oauth_states WHERE state=$1 AND sid=$3) AS session_matches,
        EXISTS(SELECT 1 FROM oauth_states WHERE state=$1 AND expires>now()) AS unexpired,
        EXISTS(SELECT 1 FROM oauth_states o JOIN "session" s ON s.sid=o.sid
          WHERE o.state=$1 AND s.sess::jsonb->'user'->>'id'=$4) AS owner_matches`,
        [state,provider,req.sessionID,req.session.user?.id || '']);
      const stateCheck=checks.rows[0];
      console.warn(`[oauth] step=${provider}-state-check present=${Boolean(stateCheck.present)} provider=${Boolean(stateCheck.provider_matches)} session=${Boolean(stateCheck.session_matches)} owner=${Boolean(stateCheck.owner_matches)} unexpired=${Boolean(stateCheck.unexpired)}`);
      const valid=await db.query('DELETE FROM oauth_states WHERE state=$1 AND sid=$2 AND provider=$3 AND expires>now() RETURNING 1',[state,req.sessionID,provider]);
      if (!valid.rowCount) {oauthFailure(provider+'-callback-state-validation','StateMismatchOrExpired');res.sendStatus(400);return;}
      try {
        if (slack) {
          const response=await fetch('https://slack.com/api/oauth.v2.access',{method:'POST',signal:AbortSignal.timeout(10000),
            body:new URLSearchParams({code,client_id:process.env.SLACK_CLIENT_ID!,client_secret:process.env.SLACK_CLIENT_SECRET!,redirect_uri:callback(provider)})});
          const data=await response.json();
          if (!response.ok || !data.ok) {oauthFailure('slack-code-exchange','SlackOAuthRejected');throw Error('SlackOAuthRejected');}
          const owner=req.session.user!.id;
          await db.query('INSERT INTO slack_connections VALUES ($1,$2) ON CONFLICT(owner) DO UPDATE SET hook=excluded.hook',
            [owner,encryptHook(owner,data.incoming_webhook.url)]);
        } else {
          const client=google();
          const {tokens}=await client.getToken(code);
          const ticket=await client.verifyIdToken({idToken:tokens.id_token!,audience:process.env.GOOGLE_CLIENT_ID});
          const profile=ticket.getPayload();
          if (!profile?.sub || !profile.email_verified || !profile.email) throw Error();
          await new Promise<void>((resolve,reject)=>req.session.regenerate(e=>e?reject(e):resolve()));
          req.session.user={id:profile.sub,email:profile.email,name:profile.name,avatar:profile.picture};
        }
        res.redirect(303,origin);
      } catch (error) {oauthFailure(provider+'-callback-exchange',safeErrorName(error));res.status(502).send('OAuth connection failed');}
    });
  }
  const adapter=new ExpressAdapter();
  adapter.setBasePath('/admin/queues');
  let initialized=false;
  app.use('/admin/queues',adminOnly,(_req,_res,next)=>{
    if (!initialized) {
      const queue=new Queue('reach-emails',{connection:{host:process.env.REDIS_HOST || '127.0.0.1',port:Number(process.env.REDIS_PORT || 6379)}});
      queue.on('error',()=>console.error('Dashboard queue unavailable'));
      createBullBoard({queues:[new BullMQAdapter(queue,{readOnlyMode:true})],serverAdapter:adapter});
      initialized=true;
    }
    next();
  },adapter.getRouter());
}
