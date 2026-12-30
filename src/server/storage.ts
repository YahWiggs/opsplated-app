import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Private object storage. Files are never public; the app hands out
 * short-lived signed URLs only after checking the caller's access.
 *
 * STORAGE_DRIVER=s3    → any S3-compatible bucket (AWS S3, Cloudflare R2, Supabase Storage)
 * STORAGE_DRIVER=local → files on disk (development only)
 */
export interface Storage {
  put(key: string, bytes: Uint8Array, mime: string): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  signedUrl(key: string, ttlSeconds?: number): Promise<string>;
  /** Remove an object. Removing one that is already gone is not an error. */
  delete(key: string): Promise<void>;
}

class LocalStorage implements Storage {
  constructor(private root: string, private secret: string) {}
  private file(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(path.resolve(this.root) + path.sep)) throw new Error("Invalid storage key");
    return p;
  }
  async put(key: string, bytes: Uint8Array) {
    const f = this.file(key);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, bytes, { flag: "wx" });
  }
  async get(key: string) {
    return new Uint8Array(await readFile(this.file(key)));
  }
  async delete(key: string) {
    await rm(this.file(key), { force: true });
  }
  async signedUrl(key: string, ttlSeconds = 300) {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = signLocal(this.secret, key, exp);
    return `/api/files/${encodeURIComponent(key)}?exp=${exp}&sig=${sig}`;
  }
}

export function signLocal(secret: string, key: string, exp: number) {
  return createHmac("sha256", secret).update(`${key}:${exp}`).digest("hex");
}

export function verifyLocalSignature(secret: string, key: string, exp: number, sig: string) {
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = Buffer.from(signLocal(secret, key, exp), "hex");
  const given = Buffer.from(sig, "hex");
  return expected.length === given.length && timingSafeEqual(expected, given);
}

class S3Storage implements Storage {
  private client: S3Client;
  constructor(private bucket: string) {
    this.client = new S3Client({
      region: process.env.S3_REGION ?? "auto",
      endpoint: process.env.S3_ENDPOINT || undefined,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
    });
  }
  async put(key: string, bytes: Uint8Array, mime: string) {
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: bytes, ContentType: mime, ServerSideEncryption: process.env.S3_SSE === "off" ? undefined : "AES256" }),
    );
  }
  async get(key: string) {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return new Uint8Array(await res.Body!.transformToByteArray());
  }
  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
  async signedUrl(key: string, ttlSeconds = 300) {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: ttlSeconds });
  }
}

let instance: Storage | null = null;

export function getStorage(): Storage {
  if (instance) return instance;
  const driver = process.env.STORAGE_DRIVER ?? "local";
  if (driver === "s3") {
    const bucket = process.env.S3_BUCKET;
    if (!bucket) throw new Error("S3_BUCKET is not set");
    instance = new S3Storage(bucket);
  } else {
    if (process.env.NODE_ENV === "production" && process.env.ALLOW_LOCAL_STORAGE !== "true") {
      throw new Error("Local file storage is for development. Set STORAGE_DRIVER=s3 in production.");
    }
    instance = new LocalStorage(process.env.LOCAL_STORAGE_DIR ?? path.join(process.cwd(), ".storage"), localSecret());
  }
  return instance;
}

export function localSecret() {
  const s = process.env.BETTER_AUTH_SECRET;
  if (!s) throw new Error("BETTER_AUTH_SECRET is not set");
  return s;
}

/** For tests. */
export function setStorage(s: Storage | null) {
  instance = s;
}
