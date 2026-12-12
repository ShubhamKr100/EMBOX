// Imported only by the smoke harness's record-only worker children.
import nodemailer from 'nodemailer';
import {appendFile} from 'node:fs/promises';
nodemailer.createTransport=()=>({sendMail:async({messageId})=>{
  await appendFile(process.env.MAIL_RECORD,messageId+'\n');
  return {messageId};
}});
