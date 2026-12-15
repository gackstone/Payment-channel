const express = require('./test/stub-express');
require('dns').promises.lookup = async () => ({ address: '93.184.216.34' });
const supa = { rows: {}, seq: 1 };
const table = (t) => (supa.rows[t] = supa.rows[t] || []);
global.fetch = async (url, init) => {
  url = String(url);
  if (url.indexOf('/rest/v1/') === -1) return { status: 200, headers:{get:()=>'application/json'}, text: async()=>'{"id":"pi"}' };
  const method = String((init && init.method) || 'GET').toUpperCase();
  const p = new URL(url).pathname.replace('/rest/v1/','');
  const q = {}; new URL(url).searchParams.forEach((v,k)=>{q[k]=v;});
  Object.keys(q).forEach(k=>{ if (String(q[k]).indexOf('eq.')===0) q[k]=String(q[k]).slice(3); });
  const t = table(p);
  const reply=(s,pl)=>({status:s,headers:{get:()=>'application/json'},text:async()=>JSON.stringify(pl)});
  if (method==='POST'){const row=Object.assign({id:'row-'+supa.seq++},JSON.parse(init.body));t.push(row);return reply(201,[row]);}
  if (method==='GET'){let rows=t.slice();if(q.id)rows=rows.filter(r=>String(r.id)===q.id);return reply(200,rows);}
  if (method==='PATCH'){const b=JSON.parse(init.body);t.filter(r=>!q.id||String(r.id)===q.id).forEach(r=>Object.assign(r,b));return reply(200,[]);}
  return reply(200,[]);
};
require.cache[require.resolve('express')] = { id:'express', filename:'express', loaded:true, exports: express };
const app = require('./server.js').app;
const mod = require('./test/stub-express');
function call(method, pathname, body, headers) {
  return new Promise((resolve) => {
    const h = Object.assign({ host:'localhost:3000' }, headers||{});
    if (body) h['content-type']='application/json';
    const r = mod.__mkReq({ method, url: pathname, headers: h, body: body||undefined });
    const res = mod.__mkRes();
    let done=false; const fin=()=>{ if(done)return; done=true; resolve({s:res.statusCode, h:res.headers, b:res.payload}); };
    const j=res.json.bind(res), e=res.end.bind(res), d=res.send.bind(res);
    res.json=(p)=>{j(p);fin();return res;}; res.end=(p)=>{e(p);fin();return res;}; res.send=(p)=>{d(p);fin();return res;};
    Promise.resolve(app(r,res)).catch(e=>console.log('BOOM', e.message)); setTimeout(fin,500);
  });
}
(async()=>{
  const log = await call('POST','/api/admin/login',{user:'Admin',pass:'Admin123'});
  console.log('login', log.s, JSON.stringify(log.h));
  const raw = log.h['set-cookie']; console.log('rawcookie', raw);
  const cookie = String(raw).split(';')[0];
  const a = await call('POST','/api/redirects',{url:'https://shop.example/thanks'},{cookie});
  console.log('add', a.s, JSON.stringify(a.b));
  const id = a.b.id;
  const { createRedirects } = require('./db/supabase-redirects');
  const { createClient } = require('./supabase/client');
  const d = createRedirects(createClient(require('./config')));
  console.log('direct activate', JSON.stringify(await d.activate(id)));
  console.log('direct select', JSON.stringify(await d.list()));
  const act = await call('POST','/api/redirects/'+id+'/activate',null,{cookie});
  console.log('activate', act.s, JSON.stringify(act.b));
  console.log('rows', JSON.stringify(supa.rows.redirects));
})();
