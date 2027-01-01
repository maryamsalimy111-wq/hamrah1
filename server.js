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
  res.json({ok:true,user:{id:user.$id,name:user.name,email:user.email,prefs}});
 }catch(error){fail(res,error);}
});
app.post('/api/login',async(req,res)=>{
 try{
  const {email,password}=req.body||{};
  if(!email||!password)return res.status(400).json({error:'ایمیل و رمز را وارد کن.'});
  const session=await aw('/account/sessions/email','POST',{email,password});
  setSession(res,session);
  const user=await aw('/account','GET',undefined,session.secret);
  res.json({ok:true,user:{id:user.$id,name:user.name,email:user.email,prefs:user.prefs||{}}});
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
 try{const {user}=await current(req);res.json({user:{id:user.$id,name:user.name,email:user.email,prefs:user.prefs||{}}});}catch(error){fail(res,error);}
});
function groupId(code){return 'g_'+crypto.createHash('sha256').update(String(code)).digest('hex').slice(0,32);}
const rowsPath=()=>'/tablesdb/'+DB+'/tables/'+TABLE+'/rows/';
async function readGroupState(code){
 try{const row=await aw(rowsPath()+groupId(code));return JSON.parse(row.payload||'{}');}
 catch(error){if(error.code===404)return {tasks:[],sessions:[],archives:[],timerPlan:null};throw error;}
}
async function writeGroupState(code,state){
 const id=groupId(code),payload=JSON.stringify(state);
 if(payload.length>95000)throw Object.assign(new Error('حجم اطلاعات بیش از حد مجاز است.'),{code:413});
 const rowData={pairId:id,payload,updatedAt:new Date().toISOString()};
 try{await aw(rowsPath()+id,'PUT',{data:rowData});}
 catch(error){
  if(error.code!==404)throw error;
  try{await aw(rowsPath(),'POST',{rowId:id,data:rowData});}
  catch(createError){if(createError.code!==409)throw createError;await aw(rowsPath()+id,'PUT',{data:rowData});}
 }
}
function validGroupForUser(user,code){
 const prefs=user.prefs||{};
 if(!prefs.group||prefs.group!==code||!['counselor','student'].includes(prefs.role))
  throw Object.assign(new Error('این گروه به حساب شما متصل نیست.'),{code:403});
 return prefs.role;
}
app.get('/api/state',async(req,res)=>{
 try{
  const {user}=await current(req),code=String(req.query.group||'');
  if(code.length<12||code.length>80)return res.status(400).json({error:'کد گروه معتبر نیست.'});
  const role=validGroupForUser(user,code),state=await readGroupState(code);
  res.json({...state,role});
 }catch(error){fail(res,error);}
});
app.put('/api/state',async(req,res)=>{
 try{
  const {user}=await current(req),body=req.body||{},code=String(body.group||'');
  if(code.length<12||code.length>80)return res.status(400).json({error:'کد گروه معتبر نیست.'});
  const role=validGroupForUser(user,code),old=await readGroupState(code);
  const oldTasks=Array.isArray(old.tasks)?old.tasks:[],incoming=Array.isArray(body.tasks)?body.tasks:[];
  const byId=new Map(oldTasks.map(t=>[String(t.id),t]));
  const submitted=new Map(incoming.filter(t=>t&&t.id).map(t=>[String(t.id),t]));
  const tasks=[];
  for(const previous of oldTasks){
   const next=submitted.get(String(previous.id));
   const mine=previous.createdBy===user.$id;
   if(!next){
    if(role==='counselor'&&mine&&previous.creatorRole==='counselor')continue;
    if(role==='student'&&mine&&previous.personal===true)continue;
    tasks.push(previous);continue;
   }
   if(role==='student'){
    const updated={...previous,done:!!next.done};
    if(updated.done!==!!previous.done){updated.doneAt=updated.done?new Date().toISOString():null;updated.doneBy=updated.done?user.$id:null;}
    tasks.push(updated);
   }else{
    if(mine&&previous.creatorRole==='counselor'){
     tasks.push({...previous,title:String(next.title||previous.title).slice(0,200),desc:String(next.desc||'').slice(0,2000),date:String(next.date||''),priority:String(next.priority||'عادی'),done:!!previous.done});
    }else tasks.push(previous);
   }
   submitted.delete(String(previous.id));
  }
  for(const next of submitted.values()){
   if(!next||!next.id||!String(next.title||'').trim())continue;
   tasks.unshift({id:String(next.id),title:String(next.title).slice(0,200),desc:String(next.desc||'').slice(0,2000),date:String(next.date||''),priority:String(next.priority||'عادی'),done:false,created:Date.now(),createdBy:user.$id,creatorRole:role,personal:role==='student'});
  }
  const oldSessions=Array.isArray(old.sessions)?old.sessions:[];
  const incomingSessions=Array.isArray(body.sessions)?body.sessions:[];
  const sessions=oldSessions.slice();
  if(role==='student'){
   const known=new Set(oldSessions.map(s=>String(s.id)));
   for(const s of incomingSessions){
    if(s&&s.id&&!known.has(String(s.id))&&Number(s.duration)>0&&Number(s.duration)<86400000){
     sessions.unshift({id:String(s.id),subject:String(s.subject||'مطالعه').slice(0,120),duration:Number(s.duration),end:Number(s.end)||Date.now(),createdBy:user.$id});
     known.add(String(s.id));
    }
   }
  }
  let timerPlan=old.timerPlan||null;
  if(role==='counselor'&&body.timerPlan!==undefined){
   const p=body.timerPlan;
   timerPlan=p&&p.subject?{subject:String(p.subject).slice(0,120),minutes:Math.max(1,Math.min(600,Number(p.minutes)||25)),updatedAt:Date.now(),updatedBy:user.$id}:null;
  }
  const state={tasks,sessions,archives:Array.isArray(old.archives)?old.archives:[],timerPlan};
  await writeGroupState(code,state);
  res.json({ok:true,savedAt:new Date().toISOString()});
 }catch(error){fail(res,error);}
});
app.get('/health',async(_req,res)=>{try{await ensureDataStore();res.json({ok:true,app:'hamrah',storage:'connected'});}catch(error){console.error('Health check:',error.message);res.status(503).json({ok:false,app:'hamrah',storage:'unavailable'});}});
app.use(express.static(__dirname,{extensions:['html']}));
app.get('*',(_req,res)=>res.sendFile(path.join(__dirname,'index.html')));
app.listen(PORT,()=>console.log('Hamrah listening on '+PORT));
