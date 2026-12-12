// HTTP client for the load generator plus the request recorder.
//
// Uses node:http with a keep-alive agent that has no socket cap (Node's global fetch pools too, but this keeps the
// concurrency limit explicit: the generator must never be the thing that serialises the load).
import http from 'node:http';
import zlib from 'node:zlib';
import { performance } from 'node:perf_hooks';

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** `GET /api/v1/settlements/<guid>/builds?x=1` -> `GET /settlements/{id}/builds` (version prefix and query dropped). */
export function normalizeLabel(method, pathAndQuery) {
  const path = pathAndQuery.split('?')[0].replace(/^\/api\/v\d+/, '').replace(GUID, '{id}');
  return `${method} ${path}`;
}

export function containsGuid(text) {
  return new RegExp(GUID.source, 'i').test(text);
}

/** Holds every request sample; one instance for the load generator, one for the browser's own requests. */
export class Recorder {
  constructor() {
    /** @type {Array<{phase:string,label:string,status:number,ms:number,t:number,error:string|null,rejection:string|null}>} */
    this.samples = [];
  }

  add(sample) {
    this.samples.push(sample);
  }
}

export class ApiClient {
  /**
   * @param {object} opts
   * @param {string} opts.base e.g. http://127.0.0.1:5290
   * @param {Recorder} opts.recorder
   * @param {() => string} opts.getPhase phase tag a request gets when it STARTS
   */
  constructor({ base, recorder, getPhase, timeoutMs = 30_000 }) {
    this.url = new URL(base);
    this.recorder = recorder;
    this.getPhase = getPhase;
    this.timeoutMs = timeoutMs;
    this.agent = new http.Agent({ keepAlive: true, maxSockets: Infinity, maxFreeSockets: 512 });
  }

  destroy() {
    this.agent.destroy();
  }

  /**
   * One request. Never throws: a network error or timeout comes back as `{ status: 0, error }`.
   * The latency runs from just before the request is created to the last byte of the body.
   * The body is only decoded/parsed when `wantBody` is set or the status is >= 400 (error ProblemDetails).
   *
   * @returns {Promise<{status:number, ms:number, headers:object, json:any, text:string, error:string|null, rejection:string|null}>}
   */
  async call({ method = 'GET', path, token, ownerId, body, headers = {}, label, wantBody = false, phase }) {
    const tag = phase ?? this.getPhase();
    const wallStart = Date.now();
    const started = performance.now();
    const reqHeaders = {
      'Accept': 'application/json',
      'Accept-Encoding': 'gzip, br',
      ...headers,
    };
    if (token) reqHeaders.Authorization = `Bearer ${token}`;
    if (ownerId) reqHeaders['X-Owner-Id'] = ownerId;
    let payload = null;
    if (body !== undefined) {
      payload = Buffer.from(JSON.stringify(body));
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = payload.length;
    }

    const raw = await new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const done = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      let req;
      try {
        req = http.request(
        {
          agent: this.agent,
          protocol: this.url.protocol,
          hostname: this.url.hostname,
          port: this.url.port,
          method,
          path,
          headers: reqHeaders,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, chunks, error: null }));
          res.on('error', (err) => done({ status: 0, headers: {}, chunks: [], error: String(err?.message ?? err) }));
          res.on('aborted', () => done({ status: 0, headers: {}, chunks: [], error: 'aborted' }));
        },
      );
      } catch (err) {
        done({ status: 0, headers: {}, chunks: [], error: String(err?.message ?? err) });
        return;
      }
      timer = setTimeout(() => {
        req.destroy(new Error(`timeout after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      req.on('error', (err) => done({ status: 0, headers: {}, chunks: [], error: String(err?.message ?? err) }));
      if (payload) req.write(payload);
      req.end();
    });
    const ms = performance.now() - started;

    let text = '';
    let json = null;
    let rejection = null;
    if (raw.status > 0 && (wantBody || raw.status >= 400) && raw.chunks.length > 0) {
      try {
        text = decode(Buffer.concat(raw.chunks), raw.headers['content-encoding']).toString('utf8');
        json = JSON.parse(text);
        if (json && typeof json.rejection === 'string') rejection = json.rejection;
      } catch {
        // not JSON: keep the text
      }
    }

    const key = label ?? normalizeLabel(method, path);
    this.recorder.add({ phase: tag, label: key, status: raw.status, ms, t: wallStart, error: raw.error, rejection });
    return { status: raw.status, ms, headers: raw.headers, json, text, error: raw.error, rejection };
  }
}

function decode(buffer, encoding) {
  switch (encoding) {
    case 'gzip':
      return zlib.gunzipSync(buffer);
    case 'br':
      return zlib.brotliDecompressSync(buffer);
    case 'deflate':
      return zlib.inflateSync(buffer);
    default:
      return buffer;
  }
}
