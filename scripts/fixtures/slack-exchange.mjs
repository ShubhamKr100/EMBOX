// Replace only the provider token exchange in the integration-test API process.
const original=globalThis.fetch;
globalThis.fetch=(url,options)=>{
  if (url!=='https://slack.com/api/oauth.v2.access') return original(url,options);
  if(options.body.get('code')!=='fixture-code') throw Error('Unexpected test code');
  return Promise.resolve(Response.json({ok:true,incoming_webhook:{url:'https://hooks.slack.com/services/T/B/fixture'}}));
};
