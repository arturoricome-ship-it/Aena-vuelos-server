'use strict';
// Licensed read-only Map.Flights API. Key never leaves the server.
const BASE='https://map.flights/api/v1';
const ATTRIBUTION='Flight data © map.flights, adsb.fi. Contains information from Mictronics Aircraft Database (ODC-BY 1.0) and plane-alert-db (sdr-enthusiasts, ODbL 1.0).';
const ORIGIN='https://arturoricome-ship-it.github.io';
const cache=new Map(),fixed='/airports/LEAL',minutes=n=>n*60000;
let day='', daily=0, blockedUntil=0;
function select(x,keys){if(!x||typeof x!=='object')return null;return Object.fromEntries(keys.split(' ').filter(k=>Object.hasOwn(x,k)).map(k=>[k,x[k]]))}
const ap='icao iata name municipality municipalityLocal country lat lon';
function cleanProfile(j){return {...select(j,'icao iata name municipality country lat lon elevationFt type tz runways departuresTotal arrivalsTotal groundTotal groundAt metar taf facts routesFromTotal routesToTotal signalCoverage'),routesFrom:(j.routesFrom||[]).map(r=>({...select(r,'routeId airlineIcao perWeek dowMask depTimeLocal flights lastFlight evidence estimate schedule'),origin:select(r.origin,ap),dest:select(r.dest,ap)})),routesTo:(j.routesTo||[]).map(r=>({...select(r,'routeId airlineIcao perWeek dowMask depTimeLocal flights lastFlight evidence estimate schedule'),origin:select(r.origin,ap),dest:select(r.dest,ap)}))}}
function cleanStats(j){return select(j,'meta movements dep arr prevMovements airlines prevAirlines airlineMovements mix otherAirlinesMovements operators types typeMovements otherTypesMovements typeCount classes days hours hoursMeasuredDep hoursMeasuredArr runways')}
function cleanHistory(j){return select(j,'windowDays basis source days distribution punctuality cancelled trend trendMissing topDestinations delayByHour carriers carrierMinFlights')}
function cleanDelays(j){return {...select(j,'date from to generatedAt departures arrivals cancelled attribution'),mostDelayed:(j.mostDelayed||[]).map(r=>({...select(r,'dir flightNumber callsign airlineIcao airlineName planTime measuredTime band basis carried flightId'),counterpart:select(r.counterpart,ap),origin:select(r.origin,ap)}))}}
function cleanWeather(j){return select(j,'range from to reports observedSince latest step points maxTemp minTemp wind days delays worstDay log attribution windshear')}
function cleanBoard(j){return {...select(j,'date dir day from to generatedAt source truncated attribution boardFetched'),rows:(j.rows||[]).map(r=>({...select(r,'key basis planTime estTime measuredTime seenTime flightNumber callsign registration codeshares airlineIcao airlineIata airlineName gate terminal belt status departedBasis band bandBasis typecode flightId estimate timing'),counterpart:select(r.counterpart,ap)}))}}
async function fetchMF(endpoint,{ttl,transform,live=false}={}){
 const key=process.env.MAPFLIGHTS_API_KEY;
 if(!key)return {ok:false,error:'Clave API no configurada'};
 const current=Date.now(),d=new Date(current).toISOString().slice(0,10);if(d!==day){day=d;daily=0;blockedUntil=0}
 const old=cache.get(endpoint);
 if(old?.pending)return old.pending;
 if(old?.value&&(current-old.at<ttl||current<blockedUntil))return {...old.value,stale:current-old.at>=ttl};
 if(current<blockedUntil||(!live&&daily>=900))return old?.value?{...old.value,stale:true}:{ok:false,error:'Cuota diaria en espera'};
 if(!live)daily++;
 const pending=(async()=>{try{
  const res=await fetch(BASE+endpoint,{headers:{'x-api-key':key,'Accept':'application/json','Accept-Language':'es','User-Agent':'CTA-Alicante-informativo/1.0'},signal:AbortSignal.timeout(15000)});
  if(res.status===429){const sec=Number(res.headers.get('Retry-After'));blockedUntil=current+minutes(Number.isFinite(sec)&&sec>0?Math.max(1,sec/60):60)}
  if(!res.ok)throw Error('HTTP '+res.status);
  const j=await res.json(),data=transform?transform(j):j;if(!data)throw Error('Datos no disponibles');
  const value={ok:true,data,at:current,attribution:res.headers.get('x-data-attribution')||ATTRIBUTION};
  cache.set(endpoint,{value,at:current});return value;
 }catch(e){if(old?.value){cache.set(endpoint,{...old,pending:null});return {...old.value,stale:true,error:e.message}}const value={ok:false,error:'Map.Flights: '+e.message};cache.set(endpoint,{value,at:current});return value}})();
 cache.set(endpoint,{...old,pending});return pending;
}
const getProfile=()=>fetchMF(fixed+'?routesLimit=2000&boardLimit=0',{ttl:minutes(15),transform:cleanProfile});
const getStats=()=>fetchMF(fixed+'/stats?mix=all',{ttl:minutes(60),transform:cleanStats});
const getHistory=()=>fetchMF(fixed+'/history',{ttl:minutes(60),transform:cleanHistory});
const getDelays=()=>fetchMF(fixed+'/delays-today',{ttl:minutes(10),transform:cleanDelays});
const getWeather=range=>fetchMF(fixed+'/weather-history?range='+range,{ttl:minutes(30),transform:cleanWeather});
const getBoard=(dir,day)=>fetchMF(fixed+'/day-board?dir='+dir+'&day='+day+'&lang=es',{ttl:minutes(day===0?15:60),transform:cleanBoard});
const getNear=()=>fetchMF('/near/38.28/-0.56/50?limit=100',{ttl:minutes(4),live:true,transform:j=>({now:j.now,total:j.total,dataDelayS:j.dataDelayS,dataDelayReady:j.dataDelayReady,ac:(j.ac||[]).filter(p=>!p.est&&!p.gndObj&&!p.posApprox&&!p.posLowAcc&&!p.posGroundMlat&&!p.gsSuspect).map(p=>select(p,'hex lat lon altBaro onGround gs track gsEst trackEst callsign registration typecode airlineIcao origin dest liveDestSource routeSource ageS refS baroRate'))})});
function register(app){
 app.get('/radar-cta-mf-test',async(req,res)=>{
  const origin=req.get('Origin');
  // Fixed sections only; not a public arbitrary API relay.
  if(origin!==ORIGIN)return res.status(403).json({ok:false,error:'Solo CTA de pruebas'});
  res.header('Access-Control-Allow-Origin',ORIGIN);res.header('Vary','Origin');res.header('Cache-Control','no-store');
  const section=req.query.section||'airport';
  const range=['24h','7d','14d','30d'].includes(req.query.range)?req.query.range:'30d';
  const day=[-1,0,1].includes(Number(req.query.day))?Number(req.query.day):0;
  let parts;
  if(section==='airport')parts={profile:getProfile(),stats:getStats()};
  else if(section==='history')parts={history:getHistory(),delays:getDelays(),arrivals:getBoard('arr',day),departures:getBoard('dep',day)};
  else if(section==='weather')parts={profile:getProfile(),weather:getWeather(range)};
  else if(section==='routes')parts={profile:getProfile()};
  else return res.status(400).json({ok:false,error:'Sección no válida'});
  try{const names=Object.keys(parts),values=await Promise.all(Object.values(parts));res.json({ok:values.some(v=>v.ok),source:'map.flights',attribution:ATTRIBUTION,parts:Object.fromEntries(names.map((k,i)=>[k,values[i]])),now:Date.now()})}catch(e){res.status(502).json({ok:false,error:'Datos de aeropuerto temporalmente no disponibles'})}
 });
}
module.exports={register,getNear,cleanProfile,cleanStats,cleanHistory,cleanDelays,cleanWeather,cleanBoard};
