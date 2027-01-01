const express=require('express');
const crypto=require('crypto');
const path=require('path');
const app=express();
const PORT=process.env.PORT||3000;
const ENDPOINT=(process.env.APPWRITE_ENDPOINT||'').replace(/\/$/,'');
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
 if(KEY&&!route.startsWith('/account'))headers['X-Appwrite-Key']=KEY;
 if(session)headers['X-Appwrite-Session']=session;
 const response=await fetch(ENDPOINT+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const raw=await response.text();
 let data={};try{data=raw?JSON.parse(raw):{};}catch{}
 if(!response.ok){
  const detail=data.message||raw.slice(0,350)||'بدون متن پاسخ';
  const error=new Error('Appwrite HTTP '+response.status+': '+detail);
  error.code=response.status;
  throw error;
 }
 return data;
}
async function ensureDataStore(){
 // The existing project uses TablesDB and already contains SharedState.
 await aw('/tablesdb/'+DB+'/tables/'+TABLE);
}
let storeReady;
app.use('/api',async(_req,res,next)=>{
 try{storeReady=storeReady||ensureDataStore();await storeReady;next();}
 catch(error){storeReady=null;console.error('Appwrite setup:',error.message);res.status(503).json({error:'اتصال به جدول آنلاین ناموفق بود: '+error.message});}
});
function cookie(req,name){
 const raw=req.headers.cookie||'';
 const part=raw.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='));
 return part?decodeURIComponent(part.slice(name.length+1)):'';
}
async function current(req){
 const token=cookie(req,'hamrah_session');
 if(!token)throw Object.assign(new Error('ابتدا وارد حساب شو.'),{code:401});
 const user=await aw('/account','GET',undefined,token);
 return {user,token};
}
function fail(res,error){
 if(error.code===429){
  if(error.retryAfter)res.set('Retry-After',error.retryAfter);
  return res.status(429).json({error:'محدودیت موقت درخواست‌های Appwrite فعال شده است. چند دقیقه صبر کن و فقط یک بار دیگر تلاش کن.'});
 }
 res.status(error.code||500).json({error:error.message||'خطای سرور'});
}
app.post('/api/signup',async(req,res)=>{
 try{
  const {name,email,password,role}=req.body||{};
  if(!name||!email||!password||password.length<8||!['counselor','student'].includes(role))return res.status(400).json({error:'نام، ایمیل، رمز حداقل ۸ حرف و نقش را کامل کن.'});
  try{
   await aw('/account','POST',{userId:crypto.randomUUID(),email,password,name});
  }catch(createError){
   // If a previous attempt created the account but session creation was rate-limited,
   // let the same email/password continue to sign-in instead of failing as duplicate.
   if(createError.code!==409)throw createError;
  }
  const session=await aw('/account/sessions/email','POST',{email,password});
  res.cookie('hamrah_session',session.secret,{httpOnly:true,secure:true,sameSite:'strict',expires:new Date(session.expire),path:'/'});
  res.json({ok:true,user:{name,email,role}});
 }catch(error){fail(res,error);}
});
app.post('/api/login',async(req,res)=>{
 try{
  const {email,password}=req.body||{};
  if(!email||!password)return res.status(400).json({error:'ایمیل و رمز را وارد کن.'});
  const session=await aw('/account/sessions/email','POST',{email,password});
  res.cookie('hamrah_session',session.secret,{httpOnly:true,secure:true,sameSite:'strict',expires:new Date(session.expire),path:'/'});
  const user=await aw('/account','GET',undefined,session.secret);
  res.json({ok:true,user:{name:user.name,email:user.email}});
 }catch(error){fail(res,error);}
});
app.post('/api/logout',async(req,res)=>{
 try{const token=cookie(req,'hamrah_session');if(token)await aw('/account/sessions/current','DELETE',undefined,token);}catch{}
 res.clearCookie('hamrah_session',{path:'/'});res.json({ok:true});
});
app.get('/api/me',async(req,res)=>{
 try{const {user}=await current(req);res.json({user:{name:user.name,email:user.email}});}catch(error){fail(res,error);}
});
function groupId(code){return 'g_'+crypto.createHash('sha256').update(String(code)).digest('hex').slice(0,32);}
const rowsPath=()=>'/tablesdb/'+DB+'/tables/'+TABLE+'/rows/';
app.get('/api/state',async(req,res)=>{
 try{
  await current(req);
  const code=String(req.query.group||'');
  if(code.length<12||code.length>80)return res.status(400).json({error:'کد گروه معتبر نیست.'});
  try{
   const row=await aw(rowsPath()+groupId(code));
   res.json(JSON.parse(row.payload||'{}'));
  }catch(error){if(error.code===404)return res.json({tasks:[],sessions:[],archives:[]});throw error;}
 }catch(error){fail(res,error);}
});
app.put('/api/state',async(req,res)=>{
 try{
  await current(req);
  const code=String((req.body||{}).group||'');
  if(code.length<12||code.length>80)return res.status(400).json({error:'کد گروه معتبر نیست.'});
  const id=groupId(code);
  const payload=JSON.stringify({
   tasks:Array.isArray(req.body.tasks)?req.body.tasks:[],
   sessions:Array.isArray(req.body.sessions)?req.body.sessions:[],
   archives:Array.isArray(req.body.archives)?req.body.archives:[]
  });
  if(payload.length>95000)return res.status(413).json({error:'حجم اطلاعات بیش از حد مجاز است.'});
  await aw(rowsPath()+id,'PUT',{data:{pairId:id,payload,updatedAt:new Date().toISOString()}});
  res.json({ok:true,savedAt:new Date().toISOString()});
 }catch(error){fail(res,error);}
});
app.get('/health',(_req,res)=>res.json({ok:true,app:'hamrah',storage:'appwrite-tablesdb'}));
app.use(express.static(__dirname,{extensions:['html']}));
app.get('*',(_req,res)=>res.sendFile(path.join(__dirname,'index.html')));
app.listen(PORT,()=>console.log('Hamrah listening on '+PORT));