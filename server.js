const express = require('express');
const path = require('path');
const app = express();
const PORT = process.env.PORT || 3000;
app.disable('x-powered-by');
app.use(express.static(__dirname, { extensions: ['html'] }));
app.get('/health', (_req,res)=>res.json({ok:true,app:'hamrah'}));
app.get('*', (_req,res)=>res.sendFile(path.join(__dirname,'index.html')));
app.listen(PORT,()=>console.log(`Hamrah listening on ${PORT}`));
