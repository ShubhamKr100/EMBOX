import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';

function key() {
  const value = Buffer.from(process.env.SLACK_ENCRYPTION_KEY || '', 'base64');
  if (value.length !== 32) throw Error('Configure SLACK_ENCRYPTION_KEY');
  return value;
}
export function encryptHook(owner:string,url:string) {
  if (!/^https:\/\/hooks\.slack\.com\/services\/[\w/-]+$/.test(url)) throw Error('Invalid Slack webhook');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',key(),iv);
  cipher.setAAD(Buffer.from(owner));
  const data = Buffer.concat([cipher.update(url,'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64');
}
export function decryptHook(owner:string,value:string) {
  const bytes = Buffer.from(value,'base64');
  const cipher = createDecipheriv('aes-256-gcm',key(),bytes.subarray(0,12));
  cipher.setAAD(Buffer.from(owner));
  cipher.setAuthTag(bytes.subarray(12,28));
  return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString();
}
