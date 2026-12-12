import {defineConfig} from 'vite';

export default defineConfig({server:{proxy:{
  '/auth':'http://127.0.0.1:3000','/admin':'http://127.0.0.1:3000','/emails':'http://127.0.0.1:3000','/senders':'http://127.0.0.1:3000'
}}});
