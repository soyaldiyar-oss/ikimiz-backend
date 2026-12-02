
require('dotenv').config();

const express = require('express');
const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');

const {
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand
} = require('@aws-sdk/client-s3');

const {
  getSignedUrl
} = require('@aws-sdk/s3-request-presigner');

const r2 = require('./r2');
const app = express();

const project = process.env.FIREBASE_PROJECT_ID;
const uid = process.env.ALLOWED_UID;
const Bucket = process.env.R2_BUCKET_NAME;

if (!project || !uid || !Bucket) {
  throw new Error('Missing environment configuration');
}

app.disable('x-powered-by');

// ==========================================
// ISTEK LOGLARI
// ==========================================

app.use((req, res, next) => {
  const start = Date.now();

  console.log(`[REQUEST] ${req.method} ${req.path}`);

  res.on('finish', () => {
    console.log(
      `[RESPONSE] ${req.method} ${req.path} - ` +
      `${res.statusCode} - ${Date.now() - start}ms`
    );
  });

  next();
});

app.use(express.json({ limit: '8kb' }));

// ==========================================
// SUNUCU DURUMU
// ==========================================

app.get('/', (_, res) => {
  res.json({
    service: 'ikimiz',
    status: 'ok'
  });
});

// ==========================================
// FIREBASE KIMLIK DOGRULAMA
// ==========================================

let certs = {};
let expires = 0;

async function authenticate(req, res, next) {
  try {
    console.log('[AUTH] Kimlik kontrolu basladi');

    const token = /^Bearer (\S+)$/.exec(
      req.headers.authorization || ''
    )?.[1];

    if (!token) {
      console.log('[AUTH ERROR] Token bulunamadi');
      return res.sendStatus(401);
    }

    const decoded = jwt.decode(token, {
      complete: true
    });

    if (
      !decoded ||
      decoded.header.alg !== 'RS256' ||
      !decoded.header.kid
    ) {
      console.log('[AUTH ERROR] Gecersiz token');
      return res.sendStatus(401);
    }

    if (
      Date.now() >= expires ||
      !Object.hasOwn(certs, decoded.header.kid)
    ) {
      console.log('[AUTH] Google sertifikalari aliniyor');

      const response = await fetch(
        'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
        {
          signal: AbortSignal.timeout(10000)
        }
      );

      if (!response.ok) {
        throw new Error('Certificate service unavailable');
      }

      certs = await response.json();

      expires = Date.now() + 1000 * Number(
        /max-age=(\d+)/.exec(
          response.headers.get('cache-control') || ''
        )?.[1] || 60
      );

      console.log('[AUTH] Sertifikalar alindi');
    }

    const cert =
      Object.hasOwn(certs, decoded.header.kid) &&
      certs[decoded.header.kid];

    if (!cert) {
      console.log('[AUTH ERROR] Sertifika bulunamadi');
      return res.sendStatus(401);
    }

    const claims = jwt.verify(token, cert, {
      algorithms: ['RS256'],
      audience: project,
      issuer: `https://securetoken.google.com/${project}`
    });

    const now = Math.floor(Date.now() / 1000);

    if (claims.sub !== uid) {
      console.log('[AUTH ERROR] Kullanici UID eslesmiyor');
      return res.sendStatus(403);
    }

    if (
      !Number.isFinite(claims.exp) ||
      !Number.isFinite(claims.iat) ||
      claims.iat > now ||
      !Number.isFinite(claims.auth_time) ||
      claims.auth_time > now
    ) {
      console.log('[AUTH ERROR] Token zaman bilgisi gecersiz');
      return res.sendStatus(403);
    }

    console.log('[AUTH] Kimlik dogrulama basarili');

    next();

  } catch (e) {
    console.error('[AUTH ERROR]', e.name, e.message);
    return res.sendStatus(401);
  }
}

// ==========================================
// YEDEKLEME ISTATISTIK PANELI
// ==========================================

app.get('/panel', (_, res) => {
  res.set('Cache-Control', 'no-store');

  res.sendFile(
    require('node:path').join(__dirname, 'panel.html')
  );
});

// ==========================================
// KORUMALI API BAGLANTILARI
// ==========================================

app.use(authenticate);

app.use('/backup', require('./backup'));

app.use('/panel/api', require('./panel'));

// ==========================================
// DESTEKLENEN DOSYA TURLERI
// ==========================================

const types = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  gif: 'image/gif',

  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',

  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  opus: 'audio/opus'
};

const validKey = key =>
  typeof key === 'string' &&
  /^(memories|album|songs)\/[a-f0-9-]{36}\.[a-z0-9]{2,5}$/.test(key);

// ==========================================
// DOSYA YUKLEME IZNI
// ==========================================

app.post('/shared/:folder', async (req, res) => {
  const { folder } = req.params;
  const { extension, size } = req.body || {};

  console.log('[UPLOAD] Yukleme istegi alindi');
  console.log('[UPLOAD] Klasor:', folder);

  if (!['memories', 'album', 'songs'].includes(folder)) {
    console.log('[UPLOAD ERROR] Gecersiz klasor');

    return res.status(400).json({
      error: 'Invalid folder'
    });
  }

  const type =
    typeof extension === 'string' &&
    Object.hasOwn(types, extension)
      ? types[extension]
      : null;

  if (!type) {
    console.log('[UPLOAD ERROR] Desteklenmeyen dosya turu');

    return res.status(400).json({
      error: 'Unsupported file type'
    });
  }

  console.log('[UPLOAD] Dosya turu:', type);

  if (
    folder === 'songs'
      ? !type.startsWith('audio/')
      : type.startsWith('audio/')
  ) {
    console.log('[UPLOAD ERROR] Dosya ve klasor uyumsuz');

    return res.status(400).json({
      error: 'File type does not match folder'
    });
  }

  if (
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 250 * 1024 * 1024
  ) {
    console.log('[UPLOAD ERROR] Gecersiz dosya boyutu');

    return res.status(400).json({
      error: 'Invalid file size (250 MB max)'
    });
  }

  console.log('[UPLOAD] Dosya boyutu:', size, 'byte');

  const key =
    `${folder}/${crypto.randomUUID()}.${extension}`;

  console.log('[R2] Imzali yukleme adresi olusturuluyor');

  const url = await getSignedUrl(
    r2,
    new PutObjectCommand({
      Bucket,
      Key: key,
      ContentType: type,
      ContentLength: size
    }),
    {
      expiresIn: 900,
      signableHeaders: new Set([
        'content-type',
        'content-length'
      ])
    }
  );

  console.log('[R2] Yukleme adresi olusturuldu');
  console.log('[UPLOAD] Yukleme izni telefona gonderildi');

  res.json({
    key,
    url,
    type
  });
});

// ==========================================
// DOSYA INDIRME IZNI
// ==========================================

app.get('/shared-url', async (req, res) => {
  const key = req.query.key;

  console.log('[DOWNLOAD] Dosya erisim istegi');

  if (!validKey(key)) {
    console.log('[DOWNLOAD ERROR] Gecersiz dosya anahtari');
    return res.sendStatus(400);
  }

  const url = await getSignedUrl(
    r2,
    new GetObjectCommand({
      Bucket,
      Key: key
    }),
    {
      expiresIn: 900
    }
  );

  console.log('[DOWNLOAD] Indirme izni olusturuldu');

  res.json({ url });
});

// ==========================================
// DOSYA SILME
// ==========================================

app.delete('/shared', async (req, res) => {
  const key = req.query.key;

  console.log('[DELETE] Silme istegi alindi');

  if (!validKey(key)) {
    console.log('[DELETE ERROR] Gecersiz dosya anahtari');
    return res.sendStatus(400);
  }

  await r2.send(
    new DeleteObjectCommand({
      Bucket,
      Key: key
    })
  );

  console.log('[DELETE] Dosya silindi');

  res.sendStatus(204);
});

// ==========================================
// GENEL HATA YONETIMI
// ==========================================

app.use((err, req, res, next) => {
  console.error('[SERVER ERROR]', err.name);
  console.error('[SERVER ERROR] HTTP:', err.$metadata?.httpStatusCode);
  console.error('[SERVER ERROR] Path:', req.path);

  if (res.headersSent) {
    return next(err);
  }

  res.status(500).json({
    error: 'Storage operation failed'
  });
});

// ==========================================
// SUNUCUYU BASLAT
// ==========================================

const PORT = process.env.PORT || 3000;

app.listen(PORT, '0.0.0.0', () => {
  console.log('====================================');
  console.log('[SERVER] Ikimiz Backend baslatildi');
  console.log('[SERVER] Port:', PORT);
  console.log('[SERVER] Firebase Project:', project);
  console.log('[SERVER] R2 Bucket:', Bucket);
  console.log('[SERVER] Istekler bekleniyor');
  console.log('====================================');
});
