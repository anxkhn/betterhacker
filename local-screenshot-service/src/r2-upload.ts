import { S3Client, PutObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';

const getR2Client = (): S3Client => {
    const accountId = process.env.R2_ACCOUNT_ID;
    const accessKeyId = process.env.R2_ACCESS_KEY_ID;
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;

    if (!accountId || !accessKeyId || !secretAccessKey) {
        throw new Error('Missing R2 credentials. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY');
    }

    return new S3Client({
        region: 'auto',
        endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        credentials: {
            accessKeyId,
            secretAccessKey,
        },
    });
};

export async function checkExists(key: string): Promise<boolean> {
    const client = getR2Client();
    const bucket = process.env.R2_BUCKET_NAME || 'betterhacker-screenshots';

    try {
        await client.send(new HeadObjectCommand({
            Bucket: bucket,
            Key: key,
        }));
        return true;
    } catch (error: any) {
        if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) {
            return false;
        }
        throw error;
    }
}

export async function uploadToR2(
    key: string,
    data: Buffer,
    contentType: string = 'image/webp'
): Promise<void> {
    const client = getR2Client();
    const bucket = process.env.R2_BUCKET_NAME || 'betterhacker-screenshots';

    await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
        CacheControl: 'public, max-age=2592000',
    }));

    console.log(`Uploaded ${key} to R2 bucket ${bucket}`);
}
