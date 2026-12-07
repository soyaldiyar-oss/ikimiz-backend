const express = require('express');
const { ListObjectsV2Command, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const r2 = require('./r2');
const router = express.Router();
const day = date => new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/Istanbul', year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
router.get('/stats', async (req,res) => {
  res.set('Cache-Control','no-store');
  const now = new Date();
  const days = Array.from({length:7},(_,i)=>({date:day(new Date(now.getTime()-(6-i)*86400000)),count:0}));
  let count=0, bytes=0, last=null, token;
  do {
    const page=await r2.send(new ListObjectsV2Command({Bucket:process.env.R2_BUCKET_NAME,Prefix:'backup/',ContinuationToken:token}));
    for(const item of page.Contents || []) {
      if(!/^backup\/[a-f0-9-]{36}\.(jpg|jpeg|png|webp|heic|heif|gif)$/i.test(item.Key || '')) continue;
      count++; bytes+=item.Size || 0;
      if(item.LastModified) {
        const date=new Date(item.LastModified);
        if(!last || date>last) last=date;
        const entry=days.find(d=>d.date===day(date)); if(entry) entry.count++;
      }
    }
    token=page.IsTruncated ? page.NextContinuationToken : undefined;
    if(page.IsTruncated && !token) throw new Error('Incomplete listing');
  } while(token);
  res.json({count,bytes,last,days,today:days[6].count,checkedAt:new Date()});
});
// Existing Firebase authentication must run before this router.
const prefix = 'device-stats/';
router.post('/device-stats', async (req,res) => {
  const {deviceId,permission,total,backed} = req.body || {};
  if (typeof deviceId !== 'string' || !/^[a-f0-9]{32}$/.test(deviceId) ||
      !['authorized','limited'].includes(permission) ||
      !Number.isSafeInteger(total) || !Number.isSafeInteger(backed) ||
      total < 0 || backed < 0 || backed > total) return res.sendStatus(400);
  await r2.send(new PutObjectCommand({Bucket:process.env.R2_BUCKET_NAME,
    Key:prefix+deviceId+'.json', ContentType:'application/json',
    Body:JSON.stringify({deviceId,permission,total,backed,updatedAt:new Date().toISOString()})}));
  res.sendStatus(204);
});
router.get('/device-stats', async (req,res) => {
  res.set('Cache-Control','no-store');
  const devices=[]; let token;
  do {
    const page=await r2.send(new ListObjectsV2Command({Bucket:process.env.R2_BUCKET_NAME,Prefix:prefix,ContinuationToken:token}));
    for(const item of page.Contents || []) {
      if(!/^device-stats\/[a-f0-9]{32}\.json$/.test(item.Key || '')) continue;
      const obj=await r2.send(new GetObjectCommand({Bucket:process.env.R2_BUCKET_NAME,Key:item.Key}));
      devices.push(JSON.parse(await obj.Body.transformToString()));
    }
    token=page.IsTruncated ? page.NextContinuationToken : undefined;
    if(page.IsTruncated && !token) throw new Error('Incomplete listing');
  } while(token);
  res.json({devices});
});
module.exports=router;
