'use strict';
// Radar beta: isolated endpoint. Sources: adsb.lol ODbL 1.0; Virtual Radar Server standing-data CC0; AENA public arrivals/departures.
// No writes to Sheets, no persistent flight archive, no provider API key.
const NAMES={VLG:'Vueling',EIN:'Aer Lingus',ANE:'Air Nostrum',IBE:'Iberia',BAW:'British Airways'};
const IATA={VLG:'VY',EIN:'EI',ANE:'YW',IBE:'IB',BAW:'BA'};
const ORIGIN='https://arturoricome-ship-it.github.io';
const ADSB_URL='https://api.adsb.lol/v2/lat/38.2822/lon/-0.558156/dist/150';
const PERIOD=4*60*1000;
const DONE_IN=new Set(['LND','ARR','REC','EQP','FNL','FIN']);
const CANCELLED=new Set(['CAN','CNX','DIV']);
const IN_FLIGHT=new Set(['IBK','FLY','AIR','DEP','OFB','TKO']);
function str(x){const s=String(x??'').trim();return /^(null|undefined|--|-)$/i.test(s)?'':s}
function upper(x){return str(x).toUpperCase()}
function airline(v){
 const [opIata,opIcao]=String(v.codigosCompania||'').split(',').map(upper);
 const iata=upper(v.iataCompania),icao=upper(v.oaciCompania);
 // Identify operating carrier, not marketing code (e.g. IB sold, ANE operated).
 if(NAMES[opIcao]&&IATA[opIcao]===opIata)return opIcao;
 if(opIcao||opIata)return '';
 if(NAMES[icao]&&(!iata||IATA[icao]===iata))return icao;
 if(!icao)return Object.keys(IATA).find(k=>IATA[k]===iata)||'';
 return '';
}
const dateFmt=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Madrid',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function localEpoch(date,hour){
 const m=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(str(date)),h=/^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(str(hour));if(!m||!h||Number(h[1])>23||Number(h[2])>59)return null;
 const want=Date.UTC(+m[3],+m[2]-1,+m[1],+h[1],+h[2],+(h[3]||0));let t=want;
 for(let i=0;i<3;i++){let p=Object.fromEntries(dateFmt.formatToParts(t).filter(x=>x.type!=='literal').map(x=>[x.type,+x.value]));let seen=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);if(seen===want)return t;t+=want-seen}
 return null; // impossible DST local time
}
function stand(v){ // Only an explicit aircraft stand field; never infer from gate or location.
 for(const k of ['puestoEstacionamiento','puestoEstacionamientoPrimero','parking','parkingPrimero','parkingAeronave','aparcamiento','aparcamientoPrimero','stand','standPrimero','standAeronave']){const s=str(v[k]);if(s && /^[A-Z0-9][A-Z0-9 /-]{0,20}$/i.test(s))return s}
 return '';
}
function makeBoard(data,dir,now){
 const rows=[];
 for(const v of data){
  let op=airline(v);if(!op||!str(v.numVuelo)||!str(v.iataOtro)||upper(v.iataAena)!=='ALC')continue;
  const marketing=upper(v.iataCompania);
  // ANE recorded with IB is legitimate. Suppress other marketing aliases when operator differs.
  if(marketing&&marketing!==IATA[op]&&!(op==='ANE'&&marketing==='IB'))continue;
  const sched=localEpoch(v.fecha,v.horaProgramada),est=localEpoch(str(v.fechaEstimada)||v.fecha,v.horaEstimada);
  const target=est??sched;if(target===null||target<now-8*3600000||target>now+36*3600000)continue;
  const number=(marketing||IATA[op])+str(v.numVuelo),other=upper(v.iataOtro),state=upper(v.estado)||'SCH';
  rows.push({id:[dir,number,v.fecha,v.horaProgramada,other].join('|'),number,op,company:NAMES[op],direction:dir,other,city:str(v.ciudadIataOtro)||other,origin:dir==='in'?other:'ALC',destination:dir==='in'?'ALC':other,scheduled:sched,estimated:est,target,timeKind:est!==null&&(est!==sched||IN_FLIGHT.has(state)||DONE_IN.has(state))?'estimada':'programada',state,done:dir==='in'?DONE_IN.has(state):IN_FLIGHT.has(state)||['FNL','FIN'].includes(state),cancelled:CANCELLED.has(state),gate:[str(v.puertaPrimera),str(v.puertaSegunda)].filter(Boolean).join(' / '),parking:stand(v),belt:[str(v.cintaPrimera),str(v.cintaSegunda)].filter(Boolean).join(' / '),terminal:str(v.terminal),type:str(v.tipoAeronave)});
 }
 // AENA sometimes publishes a Vueling flight twice as IB5xxx with an apparently
 // Iberia operator field; collapse only unique, fully corroborated physical matches.
 const aliases=new Set();
 for(const r of rows.filter(x=>x.op==='IBE'&&/^IB5\d{3}$/.test(x.number))){
  const m=rows.filter(x=>x.op==='VLG'&&x.direction===r.direction&&x.other===r.other&&x.scheduled!==null&&x.scheduled===r.scheduled&&x.estimated===r.estimated&&x.type&&x.type===r.type&&['gate','parking','belt'].every(k=>!x[k]||!r[k]||x[k]===r[k]));
  if(m.length===1){const original=m[0];original.aliases=[...new Set([...(original.aliases||[]),r.number])];aliases.add(r.id)}
 }
 // Prefer IB marketed regional record to exactly matching YW counterpart only.
 const seen=new Set();return rows.filter(r=>!aliases.has(r.id)).filter(r=>!(r.op==='ANE'&&r.number.startsWith('YW')&&rows.some(x=>x.op==='ANE'&&x.number==='IB'+r.number.slice(2)&&x.other===r.other&&x.scheduled===r.scheduled&&x.type===r.type))).filter(r=>{let k=[r.direction,r.number,r.other,r.scheduled].join('|');if(seen.has(k))return false;seen.add(k);return true});
}
function routeALC(route){
 const airports=route?._airports;
 if(!Array.isArray(airports)||airports.length!==2)return null; // no ambiguous multi-leg routes
 const a=upper(airports[0]?.iata),b=upper(airports[1]?.iata);
 if(!a||!b||a===b||!(a==='ALC'||b==='ALC'))return null;
 return {origin:a,destination:b,direction:b==='ALC'?'in':'out',other:b==='ALC'?a:b};
}
function matchBoard(callsign,op,route,board,now){
 let n=callsign.slice(3).replace(/^0+(?=\d)/,'');
 const active=board.filter(r=>r.op===op&&!r.cancelled&&!r.done&&IN_FLIGHT.has(r.state)&&r.target>=now-45*60000&&r.target<=now+3*3600000);
 const routeRows=route?active.filter(r=>r.direction===route.direction&&r.other===route.other):active;
 const exact=routeRows.filter(r=>/^\d+$/.test(n)&&r.number.slice(2).replace(/^0+(?=\d)/,'')===n);
 if(exact.length===1)return {row:exact[0],confidence:'indicativo'};
 if(route&&routeRows.length===1)return {row:routeRows[0],confidence:'probable'};
 return null;
}
async function json(url,timeout=10000){const r=await fetch(url,{headers:{'Accept':'application/json','User-Agent':'CTA-Alicante-Radar-Beta/1.0'},signal:AbortSignal.timeout(timeout)});if(!r.ok){const e=new Error('HTTP '+r.status);e.status=r.status;e.retry=r.headers.get('Retry-After');throw e}return r.json()}
function createRadar({fetchAena,selectPax=null,fetchJSON=json,clock=()=>Date.now()}){
 let board=[],boardAt=0,boardWarning='',planes=[],adsbAt=0,adsbWarn='',lastBoard=0,lastAdsb=0,blockedUntil=0,loadingBoard=null,loadingAdsb=null;
 const routeCache=new Map();
 async function lookup(cs,now){
  const cached=routeCache.get(cs);if(cached&&now-cached.time<30*60000)return cached.value;
  let value=null;try{value=await fetchJSON('https://vrs-standing-data.adsb.lol/routes/'+cs.slice(0,2)+'/'+cs+'.json',5000)}catch(e){}
  routeCache.set(cs,{time:now,value});
  if(routeCache.size>1000){for(const [k,v] of routeCache)if(now-v.time>30*60000)routeCache.delete(k);while(routeCache.size>1000)routeCache.delete(routeCache.keys().next().value)}
  return value;
 }
 async function refreshBoard(now){
  if(loadingBoard)return loadingBoard;
  if(lastBoard&&now-lastBoard<PERIOD)return;
  lastBoard=now;
  loadingBoard=(async()=>{try{const l=await fetchAena('L'),s=await fetchAena('S');if(!Array.isArray(l)||!Array.isArray(s))throw Error('Formato AENA');const select=raw=>selectPax?[...new Set([...selectPax(raw),...raw.filter(v=>airline(v)==='IBE'&&upper(v.iataCompania)==='IB')])]:raw;board=[...makeBoard(select(l),'in',now),...makeBoard(select(s),'out',now)];boardAt=clock();boardWarning=''}catch(e){boardWarning='No se ha podido actualizar AENA. Los horarios anteriores pueden estar desfasados.'}})().finally(()=>{loadingBoard=null});
  return loadingBoard;
 }
 async function refreshPositions(now){
  if(loadingAdsb)return loadingAdsb;
  if(now<blockedUntil||lastAdsb&&now-lastAdsb<PERIOD)return;
  lastAdsb=now;
  loadingAdsb=(async()=>{try{
   const data=await fetchJSON(ADSB_URL);if(!Array.isArray(data.ac))throw Error('Formato ADS-B');
   const capture=Number(data.now);adsbAt=capture>0&&Math.abs(capture-now)<15*60000?capture:now;
   const candidates=data.ac.filter(p=>/^[A-Z0-9]{4,8}$/.test(upper(p.flight))&&NAMES[upper(p.flight).slice(0,3)]&&Number.isFinite(p.lat)&&Number.isFinite(p.lon)&&Number.isFinite(p.seen_pos)&&p.seen_pos<=180).slice(0,80);
   let results=[];
   // Limit concurrent requests. Only aircraft of the five requested carriers.
   for(let i=0;i<candidates.length;i+=6)results.push(...await Promise.all(candidates.slice(i,i+6).map(async p=>{
    const cs=upper(p.flight),op=cs.slice(0,3),vrs=await lookup(cs,now),r=routeALC(vrs);
    const match=matchBoard(cs,op,r,board,now);
    if(!r&&!match)return null; // overflight/unverified route, no marker
    // A confirmed VRS non-ALC route is not overridden by a coincidental schedule number.
    if(vrs?._airports?.length===2&&!r)return null;
    const final=r||match.row, row=match?.row;
    return {id:str(p.hex)||cs,callsign:cs,op,company:NAMES[op],number:row?.number||null,link:row?.id||null,confidence:match?.confidence||'ruta indicativa',origin:final.origin,destination:final.destination,direction:final.direction,lat:p.lat,lon:p.lon,heading:Number.isFinite(p.track)?p.track:null,altitude:p.alt_baro??null,speed:p.gs??null,type:str(p.t),registration:str(p.r),positionAt:adsbAt-p.seen_pos*1000,gate:row?.gate||'',parking:row?.parking||'',target:row?.target??null,timeKind:row?.timeKind||null};
   })));
   planes=results.filter(Boolean);adsbWarn='';
  }catch(e){if(e.status===429){const n=Number(e.retry);blockedUntil=now+Math.max(PERIOD,Number.isFinite(n)&&n>0?n*1000:3600000);adsbWarn='Límite gratuito ADS-B alcanzado; reintento diferido.'}else adsbWarn='No se ha podido actualizar ADS-B. Las posiciones anteriores pueden estar desfasadas.'}})().finally(()=>{loadingAdsb=null});
  return loadingAdsb;
 }
 return async function getRadar(){
  const now=clock();await refreshBoard(now);await refreshPositions(clock());
  const current=clock();return {ok:true,board,planes:planes.filter(p=>current-p.positionAt<=10*60000),boardAt,adsbAt,boardWarning,adsbWarning:adsbWarn,refreshSeconds:PERIOD/1000,now:current,sources:{positions:'adsb.lol (ODbL 1.0)',routes:'VRS standing-data (CC0)',times:'AENA'}};
 };
}
function register(app,options){
 const get=createRadar(options);
 app.get('/radar-cta-test',async(req,res)=>{
  const origin=req.get('Origin');if(origin&&origin!==ORIGIN)return res.status(403).json({ok:false,error:'Radar solo en CTA de pruebas'});
  res.header('Access-Control-Allow-Origin',ORIGIN);res.header('Vary','Origin');res.header('Cache-Control','no-store');
  try{res.json(await get())}catch(e){res.status(502).json({ok:false,error:'Radar no disponible temporalmente'})}
 });
}
module.exports={register,createRadar,makeBoard,localEpoch,airline,routeALC,matchBoard};
