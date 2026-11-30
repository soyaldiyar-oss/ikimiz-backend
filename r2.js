require('dotenv').config();

const { S3Client } = require('@aws-sdk/client-s3');

const r2 = new S3Client({
    region: 'auto',
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    endpoint: process.env.R2_ENDPOINT.trim(),
    forcePathStyle: true,
    credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID.trim(),
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY.trim()
    }
});

module.exports = r2;