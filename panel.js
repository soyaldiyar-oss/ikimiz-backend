const express = require('express');
const { ListObjectsV2Command } = require('@aws-sdk/client-s3');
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
module.exports=router;
