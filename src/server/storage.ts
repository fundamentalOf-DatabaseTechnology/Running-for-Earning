/**
 * E7 (Sprint 3): object storage seam for reward images (R7.10, R7.11).
 *
 * This is the ONLY module that imports @aws-sdk/*. Routes talk to getObjectStorage(), which returns
 * null when the config is incomplete (the upload route then answers 503 STORAGE_NOT_CONFIGURED and the
 * server still boots). Tests inject an in-memory fake with setObjectStorage() (same pattern as setPool).
 *
 * Credentials come from the AWS SDK default provider chain only (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY /
 * AWS_SESSION_TOKEN, or an IAM role / instance profile). This module never reads, logs or passes them.
 */
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export interface ObjectStorage {
  putObject(p: { key: string; body: Buffer; contentType: string; cacheControl: string }): Promise<void>;
  deleteObject(key: string): Promise<void>;
  publicUrl(key: string): string;
}

export interface S3StorageConfig {
  bucket: string;
  region: string;
  publicBaseUrl: string; // trailing "/" already removed
  endpoint?: string;
  forcePathStyle: boolean;
}

const MAX_PUBLIC_BASE_URL = 200;

/** Reads the S3_* env vars. Returns null (with a one-line reason) when uploads cannot be configured. */
export function readStorageConfig(env: NodeJS.ProcessEnv = process.env): { config: S3StorageConfig | null; reason?: string } {
  const bucket = env.S3_BUCKET?.trim() ?? '';
  const region = env.S3_REGION?.trim() ?? '';
  const base = env.S3_PUBLIC_BASE_URL?.trim() ?? '';
  const endpoint = env.S3_ENDPOINT?.trim() ?? '';
  if (!bucket || !region || !base) {
    return { config: null, reason: 'S3_BUCKET, S3_REGION and S3_PUBLIC_BASE_URL must all be set' };
  }
  if (base.length > MAX_PUBLIC_BASE_URL || !/^https?:\/\/[^\s?#]+$/.test(base)) {
    return { config: null, reason: `S3_PUBLIC_BASE_URL must be an http(s) URL of at most ${MAX_PUBLIC_BASE_URL} chars with no query string` };
  }
  if (endpoint && !/^https?:\/\/\S+$/.test(endpoint)) {
    return { config: null, reason: 'S3_ENDPOINT must be an http(s) URL' };
  }
  return {
    config: {
      bucket,
      region,
      publicBaseUrl: base.replace(/\/+$/, ''),
      endpoint: endpoint || undefined,
      forcePathStyle: env.S3_FORCE_PATH_STYLE === '1' || env.S3_FORCE_PATH_STYLE?.toLowerCase() === 'true',
    },
  };
}

/** Amazon S3 / MinIO implementation (R7.7: no ACL; public read is configured on the bucket or CDN). */
export class S3ObjectStorage implements ObjectStorage {
  private readonly client: S3Client;

  constructor(private readonly cfg: S3StorageConfig) {
    this.client = new S3Client({
      region: cfg.region,
      ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
      forcePathStyle: cfg.forcePathStyle,
    });
  }

  async putObject(p: { key: string; body: Buffer; contentType: string; cacheControl: string }): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: p.key,
        Body: p.body,
        ContentType: p.contentType,
        ContentLength: p.body.length,
        CacheControl: p.cacheControl,
      }),
    );
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
  }

  publicUrl(key: string): string {
    return `${this.cfg.publicBaseUrl}/${key.replace(/^\/+/, '')}`;
  }
}

// undefined = not resolved yet; null = not configured (or explicitly disabled by a test).
let storage: ObjectStorage | null | undefined;
let warned = false;

/** Lazily builds the S3 implementation from env. Returns null when the config is incomplete. */
export function getObjectStorage(): ObjectStorage | null {
  if (storage === undefined) {
    const { config, reason } = readStorageConfig();
    if (!config) {
      if (!warned) {
        console.warn(`[images] object storage not configured (${reason}); uploads return 503`);
        warned = true;
      }
      return null; // not cached: env may be filled in later (e.g. tests); cheap to re-check
    }
    storage = new S3ObjectStorage(config);
  }
  return storage;
}

/** For tests: inject a fake (or null to simulate "not configured"). */
export function setObjectStorage(s: ObjectStorage | null): void {
  storage = s;
}
