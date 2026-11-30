require('dotenv').config();
const express = require('express');
const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');
const {PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand} = require('@aws-sdk/client-s3');
const {getSignedUrl} = require('@aws-sdk/s3-request-presigner');
const r2 = require('./r2');
const app = express();
const project = process.env.FIREBASE_PROJECT_ID;
const uid = process.env.ALLOWED_UID;
const Bucket = process.env.R2_BUCKET_NAME;
if (!project || !uid || !Bucket) throw new Error('Missing environment configuration');
app.disable('x-powered-by');
app.use(express.json({limit:'8kb'}));
app.get('/', (_,res)=>res.json({service:'ikimiz',status:'ok'}));
let certs = {}, expires = 0;
async function authenticate(req,res,next) {
  try {
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
    const decoded = token && jwt.decode(token,{complete:true});
    if (!decoded || decoded.header.alg !== 'RS256' || !decoded.header.kid) return res.sendStatus(401);
    if (Date.now() >= expires) {
      const response = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',{signal:AbortSignal.timeout(10000)});
      if (!response.ok) throw new Error('Certificate service unavailable');
      certs = await response.json();
      expires = Date.now()+1000*Number(/max-age=(\d+)/.exec(response.headers.get('cache-control')||'')?.[1] || 60);
    }
    const cert = Object.hasOwn(certs,decoded.header.kid) && certs[decoded.header.kid];
    if (!cert) return res.sendStatus(401);
    const claims = jwt.verify(token,cert,{algorithms:['RS256'],audience:project,issuer:`https://securetoken.google.com/${project}`});
    const now = Math.floor(Date.now()/1000);
    if (claims.sub !== uid || !Number.isFinite(claims.exp) || !Number.isFinite(claims.iat) || claims.iat > now || !Number.isFinite(claims.auth_time) || claims.auth_time > now) return res.sendStatus(403);
    next();
  } catch(e) { return res.sendStatus(401); }
}
app.use(authenticate);
const types = {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',heic:'image/heic',heif:'image/heif',gif:'image/gif',mp4:'video/mp4',mov:'video/quicktime',webm:'video/webm',mkv:'video/x-matroska',mp3:'audio/mpeg',m4a:'audio/mp4',aac:'audio/aac',wav:'audio/wav',ogg:'audio/ogg',flac:'audio/flac',opus:'audio/opus'};
const validKey = key => typeof key === 'string' && /^(memories|album|songs)\/[a-f0-9-]{36}\.[a-z0-9]{2,5}$/.test(key);
app.post('/shared/:folder',async(req,res)=>{
  const {folder}=req.params; const {extension,size}=req.body||{};
  const type=Object.hasOwn(types,extension)?types[extension]:null;
  if (!['memories','album','songs'].includes(folder)||!type|| (folder==='songs'?!type.startsWith('audio/'):type.startsWith('audio/')) || !Number.isSafeInteger(size)||size<1||size>250*1024*1024) return res.status(400).json({error:'Unsupported file or size (250 MB max)'});
  const key=`${folder}/${crypto.randomUUID()}.${extension}`;
  const url=await getSignedUrl(r2,new PutObjectCommand({Bucket,Key:key,ContentType:type,ContentLength:size}),{expiresIn:900,signableHeaders:new Set(['content-type','content-length'])});
  res.json({key,url,type});
});
app.get('/shared-url',async(req,res)=>{
  const key=req.query.key;if(!validKey(key))return res.sendStatus(400);
  const url=await getSignedUrl(r2,new GetObjectCommand({Bucket,Key:key}),{expiresIn:900});res.json({url});
});
app.delete('/shared',async(req,res)=>{
  const key=req.query.key;if(!validKey(key))return res.sendStatus(400);
  await r2.send(new DeleteObjectCommand({Bucket,Key:key}));res.sendStatus(204);
});
app.use((err,req,res,next)=>{console.error(err.name);res.status(500).json({error:'Storage operation failed'});});
app.listen(process.env.PORT||3000,'0.0.0.0');
