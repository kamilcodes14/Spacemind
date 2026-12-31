import {sample as gaiaSample,retrievedAt as snapshotTime} from './gaia-sample.js';
import {validateTool} from '../_shared/science-tools.js';
import {HttpError} from '../_shared/http.js';
const endpoints={horizons:'https://ssd.jpl.nasa.gov/api/horizons.api',mast:'https://mast.stsci.edu/api/v0/invoke',pds:'https://pds.nasa.gov/api/search/1/products',weather:'https://services.swpc.noaa.gov',launches:'https://ll.thespacedevs.com/2.3.0/launches/upcoming/'};
// Bounded responses, request timeouts, and fixed upstream hosts. Never proxy user URLs.
async function get(url,fetcher,options={},parseTable=null){
 const response=await fetcher(url,{...options,signal:options.signal??AbortSignal.timeout(parseTable?5000:25000),headers:{Accept:'application/json',...options.headers}});
 if(!response.ok||!response.body){
  const error=new HttpError(response.status===429?429:503,'This data source is temporarily unavailable. Please try again later.');
  error.upstreamStatus=response.status;
  throw error;
 }
 const reader=response.body.getReader();let size=0,text='';const decoder=new TextDecoder();
 while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>3_000_000){await reader.cancel();throw new HttpError(503,'The data source returned too much data. Narrow your query.');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();
 if(parseTable)return parseTable(text);
 try{return JSON.parse(text.replace(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,token=>/^-?\d{16,}$/.test(token)?JSON.stringify(token):token));}catch{throw new HttpError(503,'The data source returned an unreadable response.');}
}
export function parseHorizons(data){
 if(!data||data.error||typeof data.result!=='string')throw new HttpError(422,'No ephemeris matched. Check target, observer and time coverage.');
 const parts=data.result.split('$$SOE');
 if(parts.length!==2||parts[1].split('$$EOE').length!==2)
   throw new HttpError(422,'No complete, unambiguous ephemeris matched. Check the NAIF target ID.');
 const rows=parts[1].split('$$EOE')[0].trim().split('\n').map(line=>{
   const fields=line.split(',').map(v=>v.trim());
   const [jd_ut,x_km,y_km,z_km,vx_km_s,vy_km_s,vz_km_s]=[0,2,3,4,5,6,7].map(i=>finite(fields[i]));
   const vector={jd_ut,x_km,y_km,z_km,vx_km_s,vy_km_s,vz_km_s};
   if(!fields[1]||Object.values(vector).includes(null))
     throw new HttpError(503,'The ephemeris vector is incomplete. Please try again later.');
   return {...vector,calendar_ut:fields[1]};
 });
 return {rows,raw:data.result,signature:data.signature};
}
function normalizeNoaaRows(data) {
 if(!Array.isArray(data)) return [];
 if(data.length && Array.isArray(data[0])) {
  const headers=data[0].map(String);
  return data.slice(1).filter(Array.isArray).map(row=>Object.fromEntries(headers.map((key,i)=>[key,row[i]??null])));
 }
 return data.filter(row=>row&&typeof row==='object'&&!Array.isArray(row));
}
function finite(value) {
 if(typeof value==='number') return Number.isFinite(value)?value:null;
 if(typeof value!=='string'||!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[Ee][-+]?\d+)?$/.test(value.trim())) return null;
 return Number.isFinite(Number(value))?Number(value):null;
}
// NOAA SCN 26-21: the RTSW feeds include several spacecraft, newest first
// or last depending on the product. Preserve the active observations only.
function weatherRecords(name, raw) {
  let rows = normalizeNoaaRows(raw);
  if (name === 'alerts') return rows;
  if (name === 'plasma' || name === 'mag') {
    rows = rows.filter(row => !('active' in row) || row.active === true);
    if (name === 'plasma') {
      rows = rows.map(row => ({
        ...row,
        speed: row.proton_speed ?? row.speed,
        density: row.proton_density ?? row.density,
        temperature: row.proton_temperature ?? row.temperature,
      }));
    }
  }
  const time = row => Date.parse(row.time_tag || row.time_tag_utc || row.time || row.begin_time) || 0;
  return rows.sort((a, b) => time(a) - time(b));
}
function recent(rows,count) { return rows.slice(-count); }
// CDS ASU table output has a metadata block and three schema lines. Never
// convert Gaia source IDs to JS numbers, even when they look like integers.
export function parseVizier(text,hr=false) {
 const invalid=()=>{throw new HttpError(503,'VizieR returned an incomplete Gaia table.')};
 if(!/^#Name:\s*I\/355\/gaiadr3\s*$/m.test(text)||/^#.*(?:Error=|QUERY_STATUS=ERROR)/im.test(text)) invalid();
 const lines=text.split(/\r?\n/).filter(s=>s.trim()&&!s.startsWith('#'));
 const fields=hr?['Source','RA_ICRS','DE_ICRS','Plx','e_Plx','Gmag','BP-RP']:['Source','RA_ICRS','DE_ICRS','Plx','Gmag'];
 if(lines.length<3||lines.length>(hr?203:103)||lines[0].trim()!==fields.join('\t')||
    lines[1].trim()!==(hr?'deg\tdeg\tmas\tmas\tmag\tmag':'deg\tdeg\tmas\tmag')||
    lines[2].split('\t').length!==fields.length||!/^(-+\t)+-+$/.test(lines[2]))invalid();
 return lines.slice(3).map(line=>{
  const cells=line.split('\t').map(s=>s.trim());
  if(cells.length!==fields.length||!/^\d{1,19}$/.test(cells[0]))invalid();
  const row={Source:cells[0]};
  for(let i=1;i<fields.length;i++){
   const n=finite(cells[i]);
   if(n===null&&(cells[i]||i<3))invalid();
   row[fields[i]]=n
  }
  if(row.RA_ICRS<0||row.RA_ICRS>=360||Math.abs(row.DE_ICRS)>90)invalid();
  return row
 });
}
export function catalogueQuery(input){
  const {kind,params:p}=validateTool(input);
  if(!['gaia','esa','simbad','vizier','exoplanets'].includes(kind))throw Error('Unsupported public catalogue.');
  if(kind==='vizier'){
   const query=new URLSearchParams({'-source':'I/355/gaiadr3','-c':p.ra+' '+(p.dec>=0?'+':'')+p.dec,'-c.rd':String(p.radius),'-out':'Source,RA_ICRS,DE_ICRS,Plx,Gmag','-out.max':'100'});
   return {u:'https://vizier.cfa.harvard.edu/viz-bin/asu-tsv?'+query,provider:'CDS VizieR · Gaia DR3 · CfA mirror'};
  }
  const cone=(ra,dec)=>`1=CONTAINS(POINT('ICRS',${ra},${dec}),CIRCLE('ICRS',${p.ra},${p.dec},${p.radius}))`;
  const configs={
   gaia:['https://gea.esac.esa.int/tap-server/tap/sync',`SELECT TOP 200 source_id,ra,dec,parallax,parallax_over_error,phot_g_mean_mag,bp_rp FROM gaiadr3.gaia_source WHERE ${cone('ra','dec')} AND parallax>0 AND parallax_over_error>10 AND bp_rp IS NOT NULL`,'ESA Gaia DR3'],
   esa:['https://nxsa.esac.esa.int/tap-server/tap/sync',`SELECT TOP 50 observation_id,citext,ra,dec,start_utc,duration FROM xsa.v_all_observations WHERE ${cone('ra','dec')}`,'ESA XMM-Newton Science Archive'],
   simbad:['https://simbad.cds.unistra.fr/simbad/sim-tap/sync',`SELECT TOP 50 main_id,ra,dec,otype FROM basic WHERE ${cone('ra','dec')}`,'CDS SIMBAD'],
   exoplanets:['https://exoplanetarchive.ipac.caltech.edu/TAP/sync',`SELECT TOP 50 pl_name,hostname,discoverymethod,disc_year,pl_orbper,pl_rade,pl_bmasse,sy_dist FROM pscomppars WHERE LOWER(pl_name) LIKE '%${String(p.query||'').toLowerCase().replaceAll("'","''").replaceAll('%','').replaceAll('_','')}%'`,'NASA Exoplanet Archive']
  };
  const [endpoint,query,provider]=configs[kind];const u=endpoint+'?'+new URLSearchParams(kind==='exoplanets'?{query,format:'json'}:{REQUEST:'doQuery',LANG:'ADQL',FORMAT:'json',QUERY:query});
  return {u,provider};
}
function unavailable(error){
 return [0,301,302,303,307,308,404,500,502,503,504].includes(error.upstreamStatus)||
  ['TimeoutError','AbortError','TypeError'].includes(error.name);
}
async function vizierSample(url,fetcher,hr=false){
 const mirror=new URL(url);
 mirror.hostname='vizier.cds.unistra.fr';
 for(const source of [url,mirror.href]){
  try{
   const data=await get(source,fetcher,{redirect:'manual',headers:{Accept:'text/tab-separated-values, text/plain'}},text=>parseVizier(text,hr));
   return {data,source,site:source===url?'CfA mirror':'Strasbourg'};
  }catch(error){
   if(!unavailable(error)||source===mirror.href)throw error;
  }
 }
}
export async function queryProvider(input,fetcher=fetch,env={}){
 let tool;try{tool=validateTool(input);}catch(e){throw new HttpError(422,e.message);}const {kind,params:p}=tool;
 const retrieved_at=new Date().toISOString();
 if(['gaia','esa','simbad','vizier','exoplanets'].includes(kind)){
  let {u,provider}=catalogueQuery(tool);
  let data;
  try{
   try{
    if(kind==='vizier'){
     const sample=await vizierSample(u,fetcher);
     data=sample.data;
     u=sample.source;
     provider='CDS VizieR · Gaia DR3 · '+sample.site;
    }else data=await get(u,fetcher);
   }catch(error){
    // Never switch sources on throttling, auth or invalid query syntax.
    if(kind==='vizier'&&unavailable(error)){
     const tap=new URL(catalogueQuery({kind:'gaia',params:p}).u);
     tap.searchParams.set('QUERY',`SELECT TOP 100 source_id,ra,dec,parallax,phot_g_mean_mag FROM gaiadr3.gaia_source WHERE 1=CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',${p.ra},${p.dec},${p.radius}))`);
     provider='ESA Gaia DR3 · VizieR fallback';
     let result;
     for(let attempt=0;attempt<2;attempt++){
      try{
       result=await get(tap.href,fetcher,{redirect:'manual',signal:AbortSignal.timeout(14000)});
       break;
      }catch(e){
       if(!unavailable(e))throw e;
       if(!attempt){await new Promise(resolve=>setTimeout(resolve,500));continue;}
       if(p.ra!==56.75||p.dec!==24.12||p.radius!==0.1)throw e;
       return {kind,provider:'ESA Gaia DR3 · offline snapshot',source:tap.href,retrieved_at:snapshotTime,
        request:p,rows:gaiaSample.map(([Source,RA_ICRS,DE_ICRS,Plx,Gmag])=>({Source,RA_ICRS,DE_ICRS,Plx,Gmag})),
        fallback:true,snapshot:true,note:'Both live catalogues are unavailable. Saved ESA/Gaia/DPAC sample from '+snapshotTime.slice(0,10)+' for this exact cone. 100 rows in archive order. ICRS degrees at J2016.0, parallax in mas, G in mag. No membership or quality cuts.'};
      }
     }
     if(!Array.isArray(result?.metadata)||result.metadata.map(x=>x?.name?.toLowerCase()).join(',')!=='source_id,ra,dec,parallax,phot_g_mean_mag'||!Array.isArray(result.data)||result.data.length>100)throw new HttpError(503,'Invalid ESA Gaia table.');
     const rows=result.data.map(row=>{
      if(!Array.isArray(row)||row.length!==5||!/^\d+$/.test(String(row[0]))||!row.slice(1,3).every(Number.isFinite)||!row.slice(3).every(v=>v===null||Number.isFinite(v)))throw new HttpError(503,'Invalid Gaia record.');
      const [id,RA_ICRS,DE_ICRS,Plx,Gmag]=row;
      return {Source:String(id),RA_ICRS,DE_ICRS,Plx,Gmag};
     });
     return {kind,provider,source:tap.href,retrieved_at,request:p,rows,fallback:true,note:'VizieR unavailable. ESA Gaia DR3, same cone, up to 100 rows in archive order. Samples can differ. ICRS degrees at J2016.0, parallax in mas, G in mag. No membership or quality cuts.'};
    }
    if(kind==='gaia'&&([502,503,504].includes(error.upstreamStatus)||error.name==='TimeoutError')){
     const mirror=new URL(catalogueQuery({kind:'vizier',params:p}).u);
     mirror.searchParams.set('-out','Source,RA_ICRS,DE_ICRS,Plx,e_Plx,Gmag,BP-RP');
     mirror.searchParams.set('-out.max','200');
     mirror.searchParams.set('Plx','>0');
     u=mirror.href;
     const {data:sample,source,site}=await vizierSample(u,fetcher,true);
     u=source;
     provider='Gaia DR3 · VizieR '+site+' fallback';
     const rows=sample.filter(r=>r.Plx>0&&r.e_Plx>0&&r.Plx/r.e_Plx>10&&r['BP-RP']!==null)
      .map(r=>({source_id:r.Source,ra:r.RA_ICRS,dec:r.DE_ICRS,parallax:r.Plx,
       parallax_over_error:r.Plx/r.e_Plx,phot_g_mean_mag:r.Gmag,bp_rp:r['BP-RP']}));
     return {kind,provider,source:u,retrieved_at,request:p,rows,fallback:true,
      note:'ESA unavailable. VizieR returned '+sample.length+' positive-parallax records (limit 200 before cuts). Using rounded parallax and error in mas, requiring ratio > 10 and measured BP−RP. This subset may differ from ESA. No extinction or membership correction.'};
    }
    if(kind!=='simbad'||![404,502,503,504].includes(error.upstreamStatus))throw error;
    const mirror=new URL(u);
    mirror.hostname='simbad.idia.ac.za';
    u=mirror.href;
    provider='CDS SIMBAD · IDIA mirror';
    data=await get(u,fetcher);
   }
  }catch(e){
   if(e.status===429)throw new HttpError(429,provider+' rate limit reached. Try later.');
   if(e.name==='TimeoutError'||e.name==='AbortError')throw new HttpError(504,provider+' timed out. Try a narrower search.');
   if(e.upstreamStatus)throw new HttpError(503,provider+' returned HTTP '+e.upstreamStatus+'. The catalogue query did not complete.');
   if(e instanceof HttpError)throw e;
   throw new HttpError(503,provider+' could not be reached.');
  }
  const invalid=()=>{throw new HttpError(503,provider+' returned an invalid catalogue response.')};
  if(!Array.isArray(data)&&(!Array.isArray(data?.data)||!Array.isArray(data?.metadata)||!data.metadata.length||data.metadata.some(c=>!c?.name)))invalid();
  const rows=Array.isArray(data)?data:data.data.map(row=>{
   if(!Array.isArray(row)||row.length!==data.metadata.length)invalid();
   return Object.fromEntries(data.metadata.map((column,i)=>[column.name,row[i]]))
  });
  if(rows.some(row=>!row||typeof row!=='object'||Array.isArray(row)||!Object.keys(row).length))invalid();
  return {kind,provider,source:u,retrieved_at,request:p,rows,note:kind==='vizier'?'Up to 100 Gaia DR3 sources. Coordinates are ICRS degrees at epoch J2016.0, parallax in mas and G magnitude in mag. No quality or membership cuts applied.':'Bounded catalogue sample, not exhaustive. Coordinates are ICRS degrees; Gaia parallax is mas, magnitudes are mag. Null values are missing measurements. Gaia HR samples require positive parallax and parallax/error > 10; extinction is not corrected.'};
 }
 if(kind==='horizons'){
  const u=new URL(endpoints.horizons);u.search=new URLSearchParams({format:'json',COMMAND:`'${p.target}'`,CENTER:`'500@${p.observer}'`,MAKE_EPHEM:"'YES'",EPHEM_TYPE:"'VECTORS'",TLIST:`'${p.epoch.replace('T',' ').replace('Z','')}'`,TLIST_TYPE:"'CAL'",TIME_TYPE:"'UT'",OUT_UNITS:"'KM-S'",REF_PLANE:"'FRAME'",REF_SYSTEM:"'ICRF'",VEC_CORR:"'NONE'",VEC_TABLE:"'2'",CSV_FORMAT:"'YES'",OBJ_DATA:"'YES'"}).toString();
  return {kind,provider:'NASA/JPL Horizons',source:u.href,retrieved_at,request:p,...parseHorizons(await get(u.href,fetcher)),note:'Geometric state in equatorial ICRF/J2000 axes. Input and output epochs use UT (UTC from 1962 onward; UT1 earlier). Ephemerides are modeled estimates, not live telemetry.'};
 }
 if(kind==='mast'||kind==='mast-products'){
  const request=kind==='mast'?{service:'Mast.Caom.Cone',params:p,format:'json',pagesize:20,page:1}:{service:'Mast.Caom.Products',params:{obsid:p.obsid},format:'json',pagesize:30,page:1};
  const data=await get(endpoints.mast,fetcher,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({request:JSON.stringify(request)}).toString()});
  if(data.status!=='COMPLETE')throw new HttpError(503,data.status==='EXECUTING'?'The archive is still processing this query. Please retry shortly.':'The archive could not complete this query.');
  const rows=(data.data||[]).map(r=>kind==='mast'?{obsid:String(r.obsid),collection:r.obs_collection,target:r.target_name,instrument:r.instrument_name,ra_deg:r.s_ra,dec_deg:r.s_dec,exposure_s:r.t_exptime,calibration_level:r.calib_level,rights:r.dataRights}:{filename:r.productFilename,description:r.description,type:r.productType,subgroup:r.productSubGroupDescription,calibration_level:r.calib_level,size_bytes:r.size,url:typeof r.dataURI==='string'?'https://mast.stsci.edu/api/v0.1/Download/file?uri='+encodeURIComponent(r.dataURI):null});
  return {kind,provider:'STScI MAST',source:'https://mast.stsci.edu/portal/Mashup/Clients/Mast/Portal.html',retrieved_at,request:p,rows,note:'First page of archive metadata. Calibration levels and access rights come from MAST. Open an observation to list downloadable raw/processed products; restricted data may require archive sign-in.'};
 }
 if(kind==='pds'){
  const u=new URL(endpoints.pds);u.search=new URLSearchParams({keywords:p.query,limit:'20'}).toString();const data=await get(u.href,fetcher);
  const rows=(data.data||[]).map(r=>{const properties=r.properties||{},first=k=>Array.isArray(properties[k])?properties[k][0]:properties[k];return {id:r.id||first('lidvid'),title:first('pds:Identification_Area.pds:title'),processing_level:first('pds:Primary_Result_Summary.pds:processing_level'),url:r.id?endpoints.pds+'/'+encodeURIComponent(r.id):null,files:properties['ops:Data_File_Info.ops:file_ref']||[],labels:properties['ops:Label_File_Info.ops:file_ref']||[]};});
  return {kind,provider:'NASA Planetary Data System',source:u.href,retrieved_at,request:p,rows,note:'First 20 matching product records. Archive coverage is incomplete; no results does not prove no observations exist. File links come from archive metadata.'};
 }
 if(kind==='asteroids'){
  const key=env.NASA_API_KEY;
  if(!key)throw new HttpError(503,'NASA_API_KEY is not configured for this project.');
  const u=new URL('https://api.nasa.gov/neo/rest/v1/feed');
  u.search=new URLSearchParams({start_date:p.start_date,end_date:p.end_date,api_key:key}).toString();
  const data=await get(u.href,fetcher);
  const feed=data?.near_earth_objects;
  const invalid=()=>new HttpError(503,'NASA returned incomplete close-approach records. Please retry later.');
  if(!feed||typeof feed!=='object'||Array.isArray(feed)) throw invalid();
  const rows=Object.entries(feed).flatMap(([date,asteroids])=>{
    if(!Array.isArray(asteroids)||!/^\d{4}-\d\d-\d\d$/.test(date)||date<p.start_date||date>p.end_date) throw invalid();
    return asteroids.map(a=>{
      const approach=Array.isArray(a?.close_approach_data) &&
        a.close_approach_data.find(x=>x?.close_approach_date===date);
      if(!approach||!a.id||typeof a.name!=='string') throw invalid();
      const meters=a.estimated_diameter?.meters;
      const hazard=a.is_potentially_hazardous_asteroid;
      const source=typeof a.nasa_jpl_url==='string' && /^https:\/\/ssd\.jpl\.nasa\.gov\//.test(a.nasa_jpl_url)
        ? a.nasa_jpl_url : null;
      return {
        date,id:String(a.id),name:a.name,
        estimated_diameter_min_m:finite(meters?.estimated_diameter_min),
        estimated_diameter_max_m:finite(meters?.estimated_diameter_max),
        potentially_hazardous_asteroid:typeof hazard==='boolean'?hazard:null,
        close_approach_utc:approach.close_approach_date_full||date,
        miss_distance_km:finite(approach.miss_distance?.kilometers),
        relative_velocity_km_s:finite(approach.relative_velocity?.kilometers_per_second),
        source
      };
    });
  });
  return {kind,provider:'NASA NeoWs / JPL',source:'https://api.nasa.gov/neo/rest/v1/feed',retrieved_at,request:p,rows:rows.slice(0,500),note:'Close-approach forecasts, not live tracking or impact predictions. Hazard designation is a catalog classification, not a collision forecast. Estimated diameter is a range. Values and close-approach times come from NASA records.'};
 }
 if(kind==='weather'||kind==='space-weather'){
  const feeds={
   flares:'/json/goes/primary/xray-flares-7-day.json',
   plasma:'/json/rtsw/rtsw_wind_1m.json',
   kp:'/products/noaa-planetary-k-index.json',
   mag:'/json/rtsw/rtsw_mag_1m.json',
   alerts:'/products/alerts.json'
  };
  const rows={},warnings=[],timestamps={};
  // Fetch independent NOAA feeds in parallel; a partial outage must not hide healthy feeds.
  await Promise.all(Object.entries(feeds).map(async([name,path])=>{
   try{
    const raw=await get(endpoints.weather+path,fetcher);
    if(!Array.isArray(raw)) throw new Error('Unexpected NOAA response shape');
    const normalized=weatherRecords(name,raw);
    if(!Array.isArray(normalized)) throw new Error('Unexpected NOAA response shape');
    rows[name]=name==='flares'?recent(normalized,30):name==='alerts'?normalized.slice(0,10):recent(normalized,name==='kp'?24:120);
    const last=rows[name].slice().reverse().find(r=>r&&typeof r==='object');
    timestamps[name]=last?.time_tag||last?.time||last?.begin_time||last?.issue_datetime||null;
   }catch{warnings.push(`${name} data is unavailable or has an unrecognized format.`);}
  }));
  // Retain the existing NASA DONKI CME context without making it a dependency for NOAA observations.
  const start=new Date(Date.now()-7*86400000).toISOString().slice(0,10),end=new Date().toISOString().slice(0,10),cmeSource='https://ccmc.gsfc.nasa.gov/DONKI-API/get/CME?'+new URLSearchParams({startDate:start,endDate:end});
  let cmeEndpoint='https://api.nasa.gov/DONKI/CME';
  try{const nasaKey=env.NASA_API_KEY;const nasaUrl=new URL(cmeEndpoint);nasaUrl.search=new URLSearchParams({startDate:start,endDate:end,...(nasaKey?{api_key:nasaKey}:{api_key:'DEMO_KEY'})}).toString();const data=await get(nasaUrl.href,fetcher);if(!Array.isArray(data))throw new Error('Invalid CME response');rows.cmes=data;}
  catch{try{const data=await get(cmeSource,fetcher);if(!Array.isArray(data))throw new Error('Invalid CME response');rows.cmes=data;cmeEndpoint=cmeSource;warnings.push('NASA API gateway unavailable; using the NASA CCMC DONKI public endpoint.');}catch{warnings.push('NASA CME catalog is unavailable.');}}
  if(!Object.keys(rows).length)throw new HttpError(503,'Space-weather data is temporarily unavailable.');
  // Older clients expect array-valued chart series during partial outages.
  rows.plasma ??= [];
  rows.mag ??= [];
  const latest=(name,fields)=>{
    const records=(rows[name]||[]).filter(r=>fields.some(k=>finite(r?.[k])!==null));
    const time=r=>Date.parse(r.time_tag||r.time_tag_utc||r.time)||0;
    return records.sort((a,b)=>time(b)-time(a))[0]??null;
  };
  const plasma=latest('plasma',['speed','density','temperature']);
  const mag=latest('mag',['bt','bz_gsm','bz','bx_gsm','by_gsm']);
  const kp=latest('kp',['kp_index','estimated_kp','Kp','kp']);
  const normalized={
   flares:rows.flares||[],alerts:rows.alerts||[],cmes:rows.cmes||[],
   plasma:plasma?{time_tag:plasma.time_tag||plasma.time_tag_utc||plasma.time||null,speed_km_s:finite(plasma.speed),density_cm3:finite(plasma.density),temperature_k:finite(plasma.temperature)}:null,
   mag:mag?{time_tag:mag.time_tag||mag.time_tag_utc||mag.time||null,bt_nt:finite(mag.bt),bz_gsm_nt:finite(mag.bz_gsm??mag.bz),bx_gsm_nt:finite(mag.bx_gsm),by_gsm_nt:finite(mag.by_gsm)}:null,
   kp:kp?{time_tag:kp.time_tag||kp.time_tag_utc||kp.time||null,value:finite(kp.kp_index??kp.estimated_kp??kp.Kp??kp.kp)}:null
  };
  // Age must belong to the row with data, not a newer empty sample.
  for(const name of ['plasma','mag','kp']) timestamps[name]=normalized[name]?.time_tag??null;
  const freshness=Object.fromEntries(Object.entries({plasma:30,mag:30,kp:180,flares:1440}).map(([feed,limit])=>{const parsed=timestamps[feed]?Date.parse(timestamps[feed]):NaN;const age=Number.isFinite(parsed)&&parsed<=Date.now()?Math.ceil((Date.now()-parsed)/60000):null;return [feed,{age_minutes:age,stale:age===null||age>limit,threshold_minutes:limit}];}));
  const result={kind,provider:'NOAA SWPC + NASA CCMC DONKI',source:endpoints.weather,sources:{noaa:endpoints.weather,cmes:cmeEndpoint},retrieved_at,observed_at:timestamps,freshness,rows,warnings,latest:normalized,note:'NOAA records are observations, not forecasts. Source observation timestamps are retained per feed; retrieval time does not guarantee fresh observations. Plasma: speed km/s, density protons/cm³, temperature K. Magnetic field: nT, Bz in GSM coordinates. Kp is a 0–9 geomagnetic index; G1 begins at Kp 5. Solar flare class is separate from geomagnetic storm class. Empty catalogs are not an all-clear.'};
  return result;
 }
 if(kind==='launches'){
  const u=endpoints.launches+'?limit=10&mode=list&hide_recent_previous=true';const data=await get(u,fetcher);
  return {kind,provider:'The Space Devs — Launch Library 2',source:u,retrieved_at,rows:(data.results||[]).map(r=>({name:r.name,net:r.net,status:r.status?.name,provider:r.launch_service_provider?.name,pad:r.pad?.name,location:r.pad?.location?.name,url:r.url})),note:'NET means no earlier than. Launch times and status can change; this is a community-maintained schedule, not a NASA/ESA operations feed.'};
 }
 throw new HttpError(422,'Choose an archive, ephemeris, weather or launch tool.');
}
