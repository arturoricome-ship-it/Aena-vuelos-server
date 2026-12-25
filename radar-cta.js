'use strict';
// Radar beta: isolated endpoint. Sources: adsb.lol ODbL 1.0; Virtual Radar Server standing-data CC0; AENA public arrivals/departures.
// No writes to Sheets, no persistent flight archive, provider key only from server environment.
const NAMES={VLG:'Vueling',EIN:'Aer Lingus',ANE:'Air Nostrum',IBE:'Iberia',BAW:'British Airways'};
const IATA={VLG:'VY',EIN:'EI',ANE:'YW',IBE:'IB',BAW:'BA'};
const ORIGIN='https://arturoricome-ship-it.github.io';
const LOCAL_URL='https://api.adsb.lol/v2/lat/38.2822/lon/-0.558156/dist/250';
const METAR_URL='https://aviationweather.gov/api/data/metar?ids=LEAL&format=json';
const CALLSIGN_URL='https://api.adsb.lol/v2/callsign/';
const ROUTE_INDEX=require('./radar-routes.json').routes;
const LOCAL_PERIOD=16*60*1000;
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
function distanceNm(p){
 if(!Number.isFinite(p?.lat)||!Number.isFinite(p?.lon))return null;
 const rad=Math.PI/180,a=38.2822*rad,b=p.lat*rad,h=Math.sin((b-a)/2)**2+Math.cos(a)*Math.cos(b)*Math.sin((p.lon+.558156)*rad/2)**2;
 return 3440.065*2*Math.asin(Math.min(1,Math.sqrt(h)));
}
function movingFromALC(p){
 if(!Number.isFinite(p?.track)||!Number.isFinite(p?.lat)||!Number.isFinite(p?.lon))return false;
 const rad=Math.PI/180,lon=(p.lon+.558156)*rad,a=38.2822*rad,b=p.lat*rad;
 const bearing=(Math.atan2(Math.sin(lon)*Math.cos(b),Math.cos(a)*Math.sin(b)-Math.sin(a)*Math.cos(b)*Math.cos(lon))/rad+360)%360;
 return Math.abs(((p.track-bearing+540)%360)-180)<95;
}
function matchBoard(callsign,op,route,board,now,p=null){
 let n=callsign.slice(3).replace(/^0+(?=\d)/,'');
 // Exact commercial number, only within a credible time window and operating airline.
 // For an alphanumeric indicativo, future scheduled services on the same route
 // must not prevent matching the sole aircraft already reported in flight.
 const active=board.filter(r=>r.op===op&&!r.cancelled&&Number.isFinite(r.target)&&(r.direction==='in'?!r.done&&r.target>=now-45*60000&&r.target<=now+6*3600000:r.target>=now-6*3600000&&r.target<=now+30*60000));
 const routeRows=route?active.filter(r=>r.direction===route.direction&&r.other===route.other):active;
 const exact=routeRows.filter(r=>/^\d+$/.test(n)&&r.number.slice(2).replace(/^0+(?=\d)/,'')===n);
 if(exact.length===1)return {row:exact[0],confidence:'indicativo'};
 if(!route||!p)return null;
 // Do not infer identity merely from route, future schedules or parked aircraft.
 const dist=distanceNm(p),airborne=Number.isFinite(p.alt_baro)&&p.alt_baro>1000&&Number.isFinite(p.gs)&&p.gs>100;
 if(dist===null||!airborne)return null;
 const compatible=r=>!r.type||!p.t||upper(r.type)===upper(p.t);
 // Compare the remaining / elapsed time against broad physical plausibility,
 // not an ETA prediction. The time shown to users always comes from AENA.
 const minutes=dist/Math.max(180,p.gs)*60;
 const near=(r,slack)=>Math.abs((r.target-now)/60000*(r.direction==='in'?1:-1)-minutes)<=slack+minutes*.5;
 const confirmed=routeRows.filter(r=>IN_FLIGHT.has(r.state)&&compatible(r)&&near(r,50));
 if(confirmed.length===1)return {row:confirmed[0],confidence:'probable'};
 if(confirmed.length>1)return null;
 // A departing aircraft can already be airborne while AENA still says
 // gate closed/taxiing. Match only a unique very recent departure with
 // identical declared type, departure trajectory and plausible elapsed time.
 if(route.direction==='out'&&dist<=120&&movingFromALC(p)){
  const recent=routeRows.filter(r=>['CER','GCL','CLO','TXI'].includes(r.state)&&r.type&&p.t&&upper(r.type)===upper(p.t)&&r.target<=now+5*60000&&r.target>=now-45*60000&&near(r,22));
  if(recent.length===1)return {row:recent[0],confidence:'probable'};
 }
 return null;
}
function resolveLinks(results){
 // A single board row may not acquire two different aircraft. Exact numeric
 // evidence wins over a route-based inference; ties remain unlinked.
 const groups=new Map();
 for(const p of results){if(!p.link)continue;const list=groups.get(p.link)||[];list.push(p);groups.set(p.link,list)}
 for(const group of groups.values()){
  if(group.length<2)continue;
  const exact=group.filter(p=>p.confidence==='indicativo'),keep=exact.length===1?exact[0]:null;
  for(const p of group){if(p===keep)continue;p.number=null;p.link=null;p.confidence='ruta indicativa';p.gate='';p.parking='';p.target=null;p.timeKind=null}
 }
 return results.filter(p=>p.link||distanceNm(p)<=250);
}
async function json(url,timeout=10000){const headers={'Accept':'application/json','User-Agent':'CTA-Alicante-Radar-Beta/1.0'};if(new URL(url).hostname==='api.adsb.lol'&&process.env.ADSB_LOL_API_KEY)headers['x-api-key']=process.env.ADSB_LOL_API_KEY;const r=await fetch(url,{headers,signal:AbortSignal.timeout(timeout)});if(!r.ok){const e=new Error('HTTP '+r.status);e.status=r.status;e.retry=r.headers.get('Retry-After');throw e}return r.json()}
// Whitelist only documented, optional readsb fields from the existing snapshot.
function flightTelemetry(p){
 const num=(k,min=-Infinity,max=Infinity)=>Number.isFinite(p[k])&&p[k]>=min&&p[k]<=max?p[k]:null;
 const txt=k=>str(p[k]).slice(0,120)||null;
 return {model:txt('desc'),operator:txt('ownOp'),manufactureYear:txt('year'),icao24:txt('hex'),icaoType:txt('t'),
  geometricAltitude:num('alt_geom',-2000,70000),verticalRate:num('baro_rate',-20000,20000),geometricRate:num('geom_rate',-20000,20000),
  groundSpeed:num('gs',0,1200),indicatedSpeed:num('ias',0,1000),trueAirspeed:num('tas',0,1200),mach:num('mach',0,3),
  track:num('track',0,360),trueHeading:num('true_heading',0,360),magHeading:num('mag_heading',0,360),
  selectedAltitude:num('nav_altitude_mcp',-2000,70000),fmsAltitude:num('nav_altitude_fms',-2000,70000),selectedHeading:num('nav_heading',0,360),
  outsideTemp:num('oat',-110,80),totalTemp:num('tat',-110,100),windDirection:num('wd',0,360),windSpeed:num('ws',0,250),
  qnh:num('nav_qnh',800,1100),roll:num('roll',-180,180),signal:num('rssi',-120,0),positionAge:num('seen_pos',0,180),positionSource:txt('type')};
}
function createRadar({fetchAena,selectPax=null,fetchJSON=json,clock=()=>Date.now()}){
 let board=[],boardAt=0,boardWarning='',planes=[],adsbAt=0,adsbWarn='',lastBoard=0,lastAdsb=0,blockedUntil=0,loadingBoard=null,loadingAdsb=null,lastLocal=0,localAt=0,localSamples=[];
 let weather=null,lastWeather=0,loadingWeather=null;
 async function refreshWeather(now){
  if(loadingWeather)return loadingWeather;if(lastWeather&&now-lastWeather<30*60000)return;lastWeather=now;
  loadingWeather=(async()=>{try{const d=await fetchJSON(METAR_URL,8000);const m=Array.isArray(d)?d.find(x=>x.icaoId==='LEAL'):null;if(m&&Number.isFinite(m.obsTime)&&Number.isFinite(m.temp))weather={observedAt:m.obsTime*1000,temp:m.temp,category:['VFR','MVFR','IFR','LIFR'].includes(m.fltCat)?m.fltCat:null,windDirection:m.wdir??null,windSpeed:m.wspd??null}}catch(e){}})().finally(()=>{loadingWeather=null});return loadingWeather;
 }
 const discoveredRoutes=new Map();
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
 function knownRoute(cs){
  const pair=discoveredRoutes.get(cs)||ROUTE_INDEX[cs];if(!pair)return null;
  const [origin,destination]=pair;
  if(origin!=='ALC'&&destination!=='ALC')return null;
  return {origin,destination,direction:destination==='ALC'?'in':'out',other:destination==='ALC'?origin:destination};
 }
 function batchCalls(now){
  const exact=board.filter(r=>!r.cancelled&&r.target>=now-6*3600000&&r.target<=now+6*3600000&&/^\d+$/.test(r.number.slice(2))).map(r=>r.op+r.number.slice(2));
  // Known ALC routes, queried by callsign across the provider's worldwide coverage.
  // Maximum 780 indicatives in a single request; exact/current and discovered routes first.
  return [...new Set([...exact,...discoveredRoutes.keys(),...Object.keys(ROUTE_INDEX)])].filter(cs=>/^[A-Z0-9]{4,8}$/.test(cs)&&NAMES[cs.slice(0,3)]).slice(0,780);
 }
 function samples(d,now){
  if(!Array.isArray(d.ac))throw Error('Formato ADS-B');
  const capture=Number(d.now),stamp=capture>0&&Math.abs(capture-now)<15*60000?capture:now;
  return {stamp,ac:d.ac.filter(p=>/^[A-Z0-9]{4,8}$/.test(upper(p.flight))&&NAMES[upper(p.flight).slice(0,3)]&&Number.isFinite(p.lat)&&Number.isFinite(p.lon)&&Number.isFinite(p.seen_pos)&&p.seen_pos<=180).map(p=>({...p,positionAt:stamp-p.seen_pos*1000}))};
 }
 async function refreshPositions(now){
  if(loadingAdsb)return loadingAdsb;
  if(now<blockedUntil||lastAdsb&&now-lastAdsb<PERIOD)return;
  lastAdsb=now;
  loadingAdsb=(async()=>{try{
   const cs=batchCalls(now);
   const global=samples(await fetchJSON(CALLSIGN_URL+cs.join(',')),now);
   adsbAt=global.stamp;
   let warning='';
   // Only one global call/4 min and one local fallback/16 min (max 450/day).
   if(!lastLocal||now-lastLocal>=LOCAL_PERIOD){
    lastLocal=now;
    try{const local=samples(await fetchJSON(LOCAL_URL),now);localAt=local.stamp;localSamples=local.ac}
    catch(e){if(e.status===429){const n=Number(e.retry);blockedUntil=now+Math.max(PERIOD,Number.isFinite(n)&&n>0?n*1000:3600000);warning='Cuota ADS-B alcanzada en búsqueda local; posiciones globales recibidas.'}else warning='Búsqueda local adicional temporalmente no disponible.'}
   }
   const newest=new Map();
   for(const p of [...localSamples,...global.ac]){if(now-p.positionAt>10*60000)continue;const k=str(p.hex)||upper(p.flight);if(!newest.has(k)||p.positionAt>newest.get(k).positionAt)newest.set(k,p)}
   const candidates=[...newest.values()].slice(0,100);let results=[];
   for(let i=0;i<candidates.length;i+=6)results.push(...await Promise.all(candidates.slice(i,i+6).map(async p=>{
    const cs=upper(p.flight),op=cs.slice(0,3);
    let r=knownRoute(cs),vrs=null;
    if(!r){vrs=await lookup(cs,now);r=routeALC(vrs);if(r&&discoveredRoutes.size<200)discoveredRoutes.set(cs,[r.origin,r.destination])}
    const match=matchBoard(cs,op,r,board,now,p);
    if(vrs?._airports?.length===2&&!r)return null;
    if(!r&&!match)return null;
    // A wide-area lookup is only a likely ALC movement when an active/plausible
    // AENA route also matches; never treat an old static route as certainty.
    const km=Math.hypot((p.lat-38.2822)*111.32,(p.lon+0.558156)*111.32*Math.cos(38.2822*Math.PI/180));
    if(km>250*1.852&&!match)return null;
    const final=r||match.row,row=match?.row;
    return {id:str(p.hex)||cs,callsign:cs,op,company:NAMES[op],number:row?.number||null,link:row?.id||null,confidence:match?.confidence||'ruta indicativa',origin:final.origin,destination:final.destination,direction:final.direction,lat:p.lat,lon:p.lon,heading:Number.isFinite(p.track)?p.track:null,altitude:p.alt_baro??null,speed:p.gs??null,type:str(p.t),registration:str(p.r),positionAt:p.positionAt,telemetry:flightTelemetry(p),gate:row?.gate||'',parking:row?.parking||'',target:row?.target??null,timeKind:row?.timeKind||null};
   })));
   planes=resolveLinks(results.filter(Boolean));adsbWarn=warning;
  }catch(e){if(e.status===429){const n=Number(e.retry);blockedUntil=now+Math.max(PERIOD,Number.isFinite(n)&&n>0?n*1000:3600000);adsbWarn='Límite gratuito ADS-B alcanzado; reintento diferido.'}else adsbWarn='No se ha podido actualizar ADS-B. Las posiciones anteriores pueden estar desfasadas.'}})().finally(()=>{loadingAdsb=null});
  return loadingAdsb;
 }
 return async function getRadar(){
  const now=clock();const w=refreshWeather(now);await refreshBoard(now);await refreshPositions(clock());await w;
  const current=clock();return {ok:true,board,planes:planes.filter(p=>current-p.positionAt<=10*60000),boardAt,adsbAt,localAt,adsbAuthenticated:!!process.env.ADSB_LOL_API_KEY,weather:weather&&current-weather.observedAt<2*3600000?weather:null,coverage:'global-callsign',matchingVersion:5,routeIndexSize:Object.keys(ROUTE_INDEX).length,boardWarning,adsbWarning:adsbWarn,refreshSeconds:PERIOD/1000,now:current,sources:{positions:'adsb.lol (ODbL 1.0)',routes:'VRS standing-data (CC0)',times:'AENA'}};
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
module.exports={register,createRadar,makeBoard,localEpoch,airline,routeALC,matchBoard,resolveLinks};
