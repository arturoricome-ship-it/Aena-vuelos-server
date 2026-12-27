'use strict';
// Mount before the flights server's public CORS middleware. One process and one persistent volume.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const express=require('express'),{OAuth2Client}=require('google-auth-library'),{rateLimit}=require('express-rate-limit');
const aud='791335664842-8qor3a81pfbdd9cioqf8fdvnb3bilj9h.apps.googleusercontent.com';
const oauth=new OAuth2Client(aud);
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const random=(n=32)=>crypto.randomBytes(n).toString('hex');
const day=86400000;
async function google(credential){
 const ticket=await oauth.verifyIdToken({idToken:credential,audience:aud});
 const p=ticket.getPayload();
 if(!p||!p.sub||!p.email||p.email_verified!==true||!p.iat||Math.abs(Date.now()/1000-p.iat)>3600)throw Error();
 return p;
}
function clean(days){
 if(!days||typeof days!=='object'||Array.isArray(days)||Object.keys(days).length>1500)throw Error();
 const output={};
 for(const [d,s] of Object.entries(days)){
  if(!/^20\d\d-\d\d-\d\d$/.test(d)||new Date(d+'T00:00:00Z').toISOString().slice(0,10)!==d)throw Error();
  if(typeof s==="string"&&s.split("|").length===2)throw Error();
  if(typeof s!=='string'||! /^(off|libre|(?:vacaciones|baja|festivo|permiso)(?:\|(?:[01]\d|2[0-3]):[0-5]\d){0,2}|work(?:\|(?:[01]\d|2[0-3]):[0-5]\d\|(?:[01]\d|2[0-3]):[0-5]\d){1,2})$/.test(s))throw Error();
  output[d]=s;
 }
 return output;
}
function mount({dir=process.env.CTA_WIDGET_DIR,secret=process.env.CTA_WIDGET_KEY,verify=google,origin='https://cta-alicante.es'}={}){
 const api=express.Router();
 api.use((req,res,next)=>{
  res.set('Cache-Control','no-store');res.vary('Origin');
  if(req.headers.origin&&req.headers.origin!==origin)return res.sendStatus(403);
  res.set({'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Allow-Methods':'POST, OPTIONS'});
  if(req.method==='OPTIONS')return res.sendStatus(204);
  if(req.method!=='POST')return res.sendStatus(405);
  if(!req.is('application/json'))return res.sendStatus(415);
  next();
 });
 if(!dir||!path.isAbsolute(dir)||!/^[a-f0-9]{64}$/i.test(secret||''))
   return api.use((req,res)=>res.sendStatus(503));
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const master=Buffer.from(secret,'hex');
 const records=new Map(), codes=new Map(),readers=new Map(),writers=new Map();
 function index(r){
  records.set(r.id,r);writers.set(r.writer,r.id);
  if(r.reader)readers.set(r.reader,r.id);
  if(r.code)codes.set(r.code,r.id);
 }
 function unindex(r){
  if(!r)return;
  records.delete(r.id);writers.delete(r.writer);readers.delete(r.reader);codes.delete(r.code);
 }
 function save(r){
  const iv=crypto.randomBytes(12);
  const c=crypto.createCipheriv('aes-256-gcm',master,iv);
  c.setAAD(Buffer.from(r.id));
  const body=Buffer.concat([c.update(JSON.stringify(r),'utf8'),c.final()]);
  const file=path.join(dir,r.id+'.bin');
  fs.writeFileSync(file+'.tmp',Buffer.concat([iv,c.getAuthTag(),body]),{mode:0o600});
  fs.renameSync(file+'.tmp',file);
  unindex(records.get(r.id));index(r);
 }
 function remove(r){
  fs.rmSync(path.join(dir,r.id+'.bin'),{force:true});unindex(r);
 }
 for(const file of fs.readdirSync(dir).filter(x=>/^[0-9a-f]{64}\.bin$/.test(x))){
  const id=file.slice(0,64),data=fs.readFileSync(path.join(dir,file));
  const dec=crypto.createDecipheriv('aes-256-gcm',master,data.subarray(0,12));
  dec.setAAD(Buffer.from(id));dec.setAuthTag(data.subarray(12,28));
  const r=JSON.parse(Buffer.concat([dec.update(data.subarray(28)),dec.final()]));
  if(id!==r.id)throw Error('Registro no válido');
  index(r);
 }
 const purge=()=>{for(const r of records.values())if(r.until<Date.now())remove(r)};
 purge();
 setInterval(()=>{try{purge()}catch{console.error('CTA widget purge failed')}},3600000).unref();
 api.use(express.json({limit:'96kb',strict:true}));
 const limit=rateLimit({windowMs:60000,limit:40,standardHeaders:true,legacyHeaders:false,validate:{xForwardedForHeader:false}});
 const wrap=fn=>(req,res,next)=>Promise.resolve().then(()=>fn(req,res)).catch(next);
 function from(req,index){
  const m=/^Bearer ([0-9a-f]{64})$/.exec(req.get('Authorization')||'');
  if(!m)return;
  const r=records.get(index.get(hash(m[1])));
  if(r&&r.until>Date.now())return r;
 }
 const dump=(r,req)=>({days:req.body.format===2?r.days:Object.fromEntries(Object.entries(r.days).map(([k,v])=>[k,v.startsWith("work|")?v:"off"])),revision:r.revision,updated:r.updated});
 api.post('/enable',limit,wrap(async(req,res)=>{
  let p;
  try{p=await verify(req.body.credential)}catch{return res.sendStatus(401)}
  if(!p.sub||!p.email||p.email.toLowerCase()!==req.body.email)return res.sendStatus(403);
  let days;try{days=clean(req.body.days)}catch{return res.sendStatus(400)}
  const id=hash('cta:'+p.sub),previous=records.get(id),writer=random(),code=random(8),now=Date.now();
  const renewing=req.body.renew===true;
  if(renewing&&(!previous||from(req,writers)!==previous))return res.sendStatus(401);
  const r={id,days,writer:hash(writer),updated:now,until:now+30*day,revision:random(12),
   reader:renewing?previous.reader:null,code:renewing?null:hash(code),expires:now+300000,writeUntil:now+7*day};
  save(r);res.json({writer,code:renewing?null:code});
 }));
 api.post('/push',wrap((req,res)=>{
  const r=from(req,writers);
  if(!r||r.writeUntil<Date.now())return res.sendStatus(401);
  let days;try{days=clean(req.body.days)}catch{return res.sendStatus(400)}
  save({...r,days,revision:random(12),updated:Date.now()});res.json({ok:true});
 }));
 api.post('/exchange',limit,wrap((req,res)=>{
  if(!/^[a-f0-9]{16}$/.test(req.body.code||''))return res.sendStatus(401);
  const r=records.get(codes.get(hash(req.body.code)));
  if(!r||r.expires<Date.now())return res.sendStatus(401);
  const token=random();save({...r,reader:hash(token),code:null});
  res.json({...dump(r,req),token});
 }));
 api.post('/read',wrap((req,res)=>{
  const r=from(req,readers);
  if(!r)return res.sendStatus(401);
  res.json(req.body.revision===r.revision?{revision:r.revision}:dump(r,req));
 }));
 api.post('/leave',wrap((req,res)=>{
  const r=from(req,readers);if(!r)return res.sendStatus(401);
  save({...r,reader:null});res.json({ok:true});
 }));
 api.post('/erase',wrap((req,res)=>{
  const r=from(req,writers);if(!r)return res.sendStatus(401);
  remove(r);res.json({ok:true});
 }));
 api.use((req,res)=>res.sendStatus(404));
 api.use((err,req,res,next)=>res.sendStatus(err.status===400?400:503));
 return api;
}
module.exports=mount;
