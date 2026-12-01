const express = require('express');
const crypto = require('node:crypto');

const {
  PutObjectCommand
} = require('@aws-sdk/client-s3');

const {
  getSignedUrl
} = require('@aws-sdk/s3-request-presigner');

const r2 = require('./r2');
const router = express.Router();

const Bucket = process.env.R2_BUCKET_NAME;

// ==========================================
// YEDEKLEME: SADECE FOTOĞRAF TÜRLERİ
// ==========================================

const imageTypes = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  gif: 'image/gif'
};

// Onay ekranı kaldırıldığı için durum artık sabit bilgi veriyor.
router.get('/status', (req, res) => {
  res.json({
    available: true,
    uploadEnabled: true,
    mediaType: 'photo',
    videoBackup: false,
    consentRequired: false,
    wifiSupported: true,
    mobileDataSupported: true
  });
});

// ==========================================
// YEDEKLEME YÜKLEME İZNİ
// ==========================================

router.post('/upload', async (req, res) => {
  const { extension, size } = req.body || {};

  console.log('[BACKUP] Yedekleme yukleme istegi alindi');

  const type =
    typeof extension === 'string' &&
    Object.hasOwn(imageTypes, extension)
      ? imageTypes[extension]
      : null;

  if (!type) {
    console.log('[BACKUP ERROR] Desteklenmeyen dosya turu');

    return res.status(400).json({
      error: 'Unsupported file type'
    });
  }

  if (
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 250 * 1024 * 1024
  ) {
    console.log('[BACKUP ERROR] Gecersiz dosya boyutu');

    return res.status(400).json({
      error: 'Invalid file size (250 MB max)'
    });
  }

  // Yedekler paylaşılan klasörlerden ayrı, kendi öneki altında durur.
  const key = `backup/${crypto.randomUUID()}.${extension}`;

  console.log('[BACKUP] Imzali yukleme adresi olusturuluyor');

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

  console.log('[BACKUP] Yukleme izni telefona gonderildi');

  res.json({
    key,
    url,
    type
  });
});

module.exports = router;
