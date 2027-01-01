const express=require('express');
const crypto=require('crypto');
const app=express();
const PORT=process.env.PORT||3000;
const ENDPOINT=(process.env.APPWRITE_ENDPOINT||'').replace(/\/$/,'');
const PROJECT=process.env.APPWRITE_PROJECT_ID;
const KEY=process.env.APPWRITE_API_KEY;
const DB='hamrah_online';
const TABLE='shared_data';
app.disable('x-powered-by');
app.use(express.json({limit:'1mb'}));
app.use(express.urlencoded({extended:false}));
function ready(){if(!ENDPOINT||!PROJECT||!KEY)throw new Error('Appwrite environment is incomplete');}
async function aw(path,method='GET',body,session){
 ready();
 const headers={'X-Appwrite-Project':PROJECT,'Content-Type':'application/json'};
 if(KEY&&!path.startsWith('/account'))headers['X-Appwrite-Key']=KEY;
 if(session)headers['X-Appwrite-Session']=session;
 const r=await fetch(ENDPOINT+path,{method,headers,body:body?JSON.stringify(body):undefined});
 const raw=await r.text();
 let data={};try{data=raw?JSON.parse(raw):{};}catch{}
 if(!r.ok) {const detail=data.message||raw.slice(0,500)||'بدون متن پاسخ';const e=new Error('Appwrite HTTP '+r.status+': '+detail);e.code=r.status;throw e;}
 return data;
}
async function ensureDataStore(){
 try{await aw('/databases/'+DB,'POST',{databaseId:DB,name:'Hamrah Online'});}catch(e){if(e.code!==409)throw e;}
 try{await aw('/databases/'+DB+'/collections/'+TABLE,'POST',{collectionId:TABLE,name:'Shared data',permissions:[],documentSecurity:false});}catch(e){if(e.code!==409)throw e;}
 try{await aw('/databases/'+DB+'/collections/'+TABLE+'/attributes/mediumtext','POST',{key:'payload',required:true});}catch(e){if(e.code!==409)throw e;}
}
let storeReady;
app.use('/api',async(_req,res,next)=>{try{storeReady=storeReady||ensureDataStore();await storeReady;next();}catch(e){console.error('Appwrite setup:',e.message);res.status(503).json({error:'ذخیره‌سازی آنلاین آماده نیست: '+e.message});}});
function cookie(req,name){const s=req.headers.cookie||'';const m=s.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='));return m?decodeURIComponent(m.slice(name.length+1)):'';}
async function current(req){const token=cookie(req,'hamrah_session');if(!token)throw Object.assign(new Error('ابتدا وارد حساب شو.'),{code:401});const u=await aw('/account','GET',null,token);return {user:u,token};}
function fail(res,e){res.status(e.code||500).json({error:e.message||'خطای سرور'});}
app.post('/api/signup',async(req,res)=>{try{
 const {name,email,password,role}=req.body||{};
 if(!name||!email||!password||password.length<8||!['counselor','student'].includes(role))return res.status(400).json({error:'نام، ایمیل، رمز حداقل ۸ حرف و نقش را کامل کن.'});
 await aw('/account','POST',{userId:crypto.randomUUID(),email,password,name});
 const s=await aw('/account/sessions/email','POST',{email,password});
 res.cookie('hamrah_session',s.secret,{httpOnly:true,secure:true,sameSite:'strict',expires:new Date(s.expire),path:'/'});
 res.json({ok:true,user:{name,email,role}});
 }catch(e){fail(res,e);}});
app.post('/api/login',async(req,res)=>{try{
 const {email,password}=req.body||{};if(!email||!password)return res.status(400).json({error:'ایمیل و رمز را وارد کن.'});
 const s=await aw('/account/sessions/email','POST',{email,password});
 res.cookie('hamrah_session',s.secret,{httpOnly:true,secure:true,sameSite:'strict',expires:new Date(s.expire),path:'/'});
 const u=await aw('/account','GET',null,s.secret);
 res.json({ok:true,user:{name:u.name,email:u.email}});
 }catch(e){fail(res,e);}});
app.post('/api/logout',async(req,res)=>{try{const t=cookie(req,'hamrah_session');if(t)await aw('/account/sessions/current','DELETE',null,t);}catch{}res.clearCookie('hamrah_session',{path:'/'});res.json({ok:true});});
app.get('/api/me',async(req,res)=>{try{const {user}=await current(req);res.json({user:{name:user.name,email:user.email}});}catch(e){fail(res,e);}});
function groupId(code){return 'g_'+crypto.createHash('sha256').update(String(code)).digest('hex').slice(0,32);}
app.get('/api/state',async(req,res)=>{try{await current(req);const code=String(req.query.group||'');if(code.length<12||code.length>80)return res.status(400).json({error:'کد گروه معتبر نیست.'});try{const d=await aw('/databases/'+DB+'/collections/'+TABLE+'/documents/'+groupId(code));res.json(JSON.parse(d.payload||'{}'));}catch(e){if(e.code===404)return res.json({tasks:[],sessions:[],archives:[]});throw e;}}catch(e){fail(res,e);}});
app.put('/api/state',async(req,res)=>{try{await current(req);const code=String(req.body.group||'');if(code.length<12||code.length>80)return res.status(400).json({error:'کد گروه معتبر نیست.'});const docId=groupId(code);const payload=JSON.stringify({tasks:Array.isArray(req.body.tasks)?req.body.tasks:[],sessions:Array.isArray(req.body.sessions)?req.body.sessions:[],archives:Array.isArray(req.body.archives)?req.body.archives:[]});if(payload.length>95000)return res.status(413).json({error:'حجم اطلاعات بیش از حد مجاز است.'});
 try{await aw('/databases/'+DB+'/collections/'+TABLE+'/documents/'+docId,'PATCH',{data:{payload}});}catch(e){if(e.code!==404)throw e;await aw('/databases/'+DB+'/collections/'+TABLE+'/documents','POST',{documentId:docId,data:{payload}});}
 res.json({ok:true,savedAt:new Date().toISOString()});}catch(e){fail(res,e);}});
app.get('/health',(_req,res)=>res.json({ok:true,app:'hamrah',storage:'appwrite'}));
app.use(express.static(__dirname,{extensions:['html']}));
app.get('*',(_req,res)=>res.sendFile(require('path').join(__dirname,'index.html')));
app.listen(PORT,()=>console.log('Hamrah listening on '+PORT));
