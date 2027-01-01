const express=require('express');
const crypto=require('crypto');
const path=require('path');
const app=express();
const PORT=process.env.PORT||3000;
const ENDPOINT=(process.env.APPWRITE_ENDPOINT||'https://fra.cloud.appwrite.io/v1').replace(/\/$/,'');
const PROJECT=process.env.APPWRITE_PROJECT_ID;
const KEY=process.env.APPWRITE_API_KEY;
const DB='6b36d8210010728dc8c0';
const TABLE='SharedState';
app.disable('x-powered-by');
app.use(express.json({limit:'1mb'}));
app.use(express.urlencoded({extended:false}));
function ready(){if(!ENDPOINT||!PROJECT||!KEY)throw new Error('تنظیمات Appwrite کامل نیست.');}
async function aw(route,method='GET',body,session){
 ready();
 const headers={'X-Appwrite-Project':PROJECT,'Content-Type':'application/json','X-Appwrite-Response-Format':'1.6.0'};
 if(KEY&&(route==='/account/sessions/email'||route.startsWith('/tablesdb/')))headers['X-Appwrite-Key']=KEY;
 if(session){const secret=decodeURIComponent(String(session));headers['Cookie']='a_session_'+PROJECT+'='+encodeURIComponent(secret);headers['X-Appwrite-Session']=secret;}
 const response=await fetch(ENDPOINT+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const raw=await response.text();
 let data={};try{data=raw?JSON.parse(raw):{};}catch{}
 if(!response.ok){
  const error=new Error('Appwrite HTTP '+response.status+': '+(data.message||raw.slice(0,250)||'بدون متن پاسخ'));
  error.code=response.status;
  const retry=response.headers.get('retry-after');if(retry)error.retryAfter=retry;
  throw error;
 }
 return data;
}
async function ensureDataStore(){await aw('/tablesdb/'+DB+'/tables/'+TABLE);}
let storeReady;
app.use(['/api/state'],async(_req,res,next)=>{
 try{storeReady=storeReady||ensureDataStore();await storeReady;next();}
 catch(error){storeReady=null;console.error('Appwrite setup:',error.message);res.status(503).json({error:'اتصال به جدول آنلاین ناموفق بود. تنظیمات دیتابیس را بررسی کن.'});}
});
function cookie(req,name){
 const raw=req.headers.cookie||'';
 const part=raw.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='));
 if(!part)return '';
 try{return decodeURIComponent(part.slice(name.length+1));}catch{return '';}
}
async function current(req){
 const token=cookie(req,'hamrah_session');
 if(!token)throw Object.assign(new Error('ابتدا وارد حساب شو.'),{code:401});
 const user=await aw('/account','GET',undefined,token);
 return {user,token};
}
async function updatePrefs(token,user,prefs){
 const merged={...(user.prefs||{}),...prefs};
 const saved=await aw('/account/prefs','PATCH',{prefs:merged},token);
 return saved.prefs||merged;
}
function fail(res,error){
 if(error.code===429){
  if(error.retryAfter)res.set('Retry-After',error.retryAfter);
  return res.status(429).json({error:'محدودیت موقت درخواست‌های ورود فعال شده است. کمی بعد دوباره تلاش کن.'});
 }
 console.error('API error:',error.message);
 res.status(error.code||500).json({error:error.message||'خطای سرور'});
}
function setSession(res,session){
 if(!session||!session.secret)throw new Error('Appwrite نشست ورود را برنگرداند؛ دسترسی sessions.write کلید API را بررسی کن.');
 res.cookie('hamrah_session',session.secret,{httpOnly:true,secure:true,sameSite:'strict',expires:new Date(session.expire),path:'/'});
}
app.post('/api/signup',async(req,res)=>{
 try{
  const {name,email,password,role,group}=req.body||{};
  if(!name||!email||!password||password.length<8||!['counselor','student'].includes(role))return res.status(400).json({error:'نام، ایمیل، رمز حداقل ۸ نویسه و نقش را کامل کن.'});
  if(typeof group!=='string'||group.length<12||group.length>80)return res.status(400).json({error:'کد گروه معتبر نیست.'});
  try{await aw('/account','POST',{userId:crypto.randomUUID(),email,password,name});}
  catch(createError){if(createError.code!==409)throw createError;}
  const session=await aw('/account/sessions/email','POST',{email,password});
  setSession(res,session);
  const user=await aw('/account','GET',undefined,session.secret);
  let prefs=user.prefs||{};
  if(!prefs.group||!prefs.role)prefs=await updatePrefs(session.secret,user,{group:prefs.group||group,role:prefs.role||role});
  res.json({ok:true,user:{name:user.name,email:user.email,prefs}});
 }catch(error){fail(res,error);}
});
app.post('/api/login',async(req,res)=>{
 try{
  const {email,password}=req.body||{};
  if(!email||!password)return res.status(400).json({error:'ایمیل و رمز را وارد کن.'});
  const session=await aw('/account/sessions/email','POST',{email,password});
  setSession(res,session);
  const user=await aw('/account','GET',undefined,session.secret);
  res.json({ok:true,user:{name:user.name,email:user.email,prefs:user.prefs||{}}});
 }catch(error){fail(res,error);}
});
app.post('/api/group/setup',async(req,res)=>{
 try{
  const {user,token}=await current(req);
  const requestedRole=req.body&&req.body.role;
  if(!['counselor','student'].includes(requestedRole))return res.status(400).json({error:'نقش حساب را انتخاب کن.'});
  const existing=user.prefs||{};
  let group=String(req.body.group||'').trim();
  if(existing.group&&existing.role===requestedRole)group=existing.group;
  if(!group&&requestedRole==='counselor')group=crypto.randomBytes(12).toString('hex');
  if(group.length<12||group.length>80)return res.status(400).json({error:'برای حساب همراه، کد گروه مشاور را وارد کن.'});
  const prefs=await updatePrefs(token,user,{group,role:requestedRole});
  res.json({ok:true,group,role:requestedRole,prefs});
 }catch(error){fail(res,error);}
});
app.post('/api/logout',async(req,res)=>{
 try{const token=cookie(req,'hamrah_session');if(token)await aw('/account/sessions/current','DELETE',undefined,token);}catch{}
 res.clearCookie('hamrah_session',{path:'/',secure:true,sameSite:'strict'});res.json({ok:true});
});
app.get('/api/me',async(req,res)=>{
 try{const {user}=await current(req);res.json({user:{name:user.name,email:user.email,prefs:user.prefs||{}}});}catch(error){fail(res,error);}
});
function groupId(code){return 'g_'+crypto.createHash('sha256').update(String(code)).digest('hex').slice(0,32);}
const rowsPath=()=>'/tablesdb/'+DB+'/tables/'+TABLE+'/rows/';
app.get('/api/state',async(req,res)=>{
 try{
  await current(req);
  const code=String(req.query.group||'');
  if(code.length<12||code.length>80)return res.status(400).json({error:'کد گروه معتبر نیست.'});
  try{const row=await aw(rowsPath()+groupId(code));res.json(JSON.parse(row.payload||'{}'));}
  catch(error){if(error.code===404)return res.json({tasks:[],sessions:[],archives:[]});throw error;}
 }catch(error){fail(res,error);}
});
app.put('/api/state',async(req,res)=>{
 try{
  await current(req);
  const code=String((req.body||{}).group||'');
  if(code.length<12||code.length>80)return res.status(400).json({error:'کد گروه معتبر نیست.'});
  const id=groupId(code);
  const payload=JSON.stringify({tasks:Array.isArray(req.body.tasks)?req.body.tasks:[],sessions:Array.isArray(req.body.sessions)?req.body.sessions:[],archives:Array.isArray(req.body.archives)?req.body.archives:[]});
  if(payload.length>95000)return res.status(413).json({error:'حجم اطلاعات بیش از حد مجاز است.'});
  const rowData={pairId:id,payload,updatedAt:new Date().toISOString()};
  try{await aw(rowsPath()+id,'PUT',{data:rowData});}
  catch(error){
   if(error.code!==404)throw error;
   try{await aw(rowsPath(),'POST',{rowId:id,data:rowData});}
   catch(createError){if(createError.code!==409)throw createError;await aw(rowsPath()+id,'PUT',{data:rowData});}
  }
  res.json({ok:true,savedAt:new Date().toISOString()});
 }catch(error){fail(res,error);}
});
app.get('/health',async(_req,res)=>{try{await ensureDataStore();res.json({ok:true,app:'hamrah',storage:'connected'});}catch(error){console.error('Health check:',error.message);res.status(503).json({ok:false,app:'hamrah',storage:'unavailable'});}});
app.use(express.static(__dirname,{extensions:['html']}));
app.get('*',(_req,res)=>res.sendFile(path.join(__dirname,'index.html')));
app.listen(PORT,()=>console.log('Hamrah listening on '+PORT));
