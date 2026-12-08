import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";

export const USER_AGENT = "RTF3563/Furnace (github.com/RTF3563/Minecraft-Server-Luncher)";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** fetch + 재시도 (네트워크 오류, 429, 5xx) */
export async function request(url: string, init: RequestInit = {}, retries = 3): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const headers = new Headers(init.headers);
      if (!headers.has("User-Agent")) headers.set("User-Agent", USER_AGENT);
      const res = await fetch(url, { ...init, headers });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status} ${url}`);
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
      await sleep(1000 * 2 ** attempt);
    }
  }
  throw lastErr;
}

export async function getJson<T = any>(url: string, retries = 3): Promise<T> {
  const res = await request(url, {}, retries);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return (await res.json()) as T;
}

/** 파일 받기 (sha256 확인, 받은 바이트 진행률) */
export async function download(url: string, dest: string, sha256?: string, onBytes?: (done: number, total: number) => void) {
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const tmp = dest + ".part";
  const res = await request(url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} ${url}`);
  const total = Number(res.headers.get("content-length")) || 0;
  let done = 0;
  const hash = crypto.createHash("sha256");
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      done += chunk.length;
      hash.update(chunk);
      onBytes?.(done, total);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as any), counter, fs.createWriteStream(tmp));
    if (sha256 && hash.digest("hex") !== sha256.toLowerCase()) throw new Error(`checksum mismatch: ${url}`);
    await fs.promises.rename(tmp, dest);
  } catch (e) {
    await fs.promises.rm(tmp, { force: true });
    throw e;
  }
}
