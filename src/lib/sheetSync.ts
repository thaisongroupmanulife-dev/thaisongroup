export const DEFAULT_SHEET_SYNC_URL =
  'https://script.google.com/macros/s/AKfycbzxP0N3GtDLOVzIsAJWwqD0aGLsS2JMCMcMgY2OwxqRsonEIJzXtCiDtSroUxv30vEEzw/exec';

const SHEET_URL = (import.meta.env.VITE_SHEET_SYNC_URL || DEFAULT_SHEET_SYNC_URL).trim();
const SHEET_TOKEN = (import.meta.env.VITE_SHEET_SYNC_SECRET || '').trim();

const IDB_NAME = 'tsdb';
const IDB_STORE = 's';
const SYNC_META_KEY = '__ts_sheet_meta_v1__';
const KV_KEY_PATTERN = /^ts\.[a-zA-Z0-9_.\-]+$/;
const POLL_INTERVAL_MS = 25_000;

export interface LocalUploadRecord {
  type: string;
  area: string;
  date: string;
  file: string;
  h: string[];
  rows: Record<string, unknown>[];
}

export interface SyncStatusCounts {
  kvCount: number;
  uploadCount: number;
  accountCount: number;
  reportLabels: string[];
}

export interface SheetSyncCallbacks {
  onStatus?: (state: 'idle' | 'syncing' | 'synced' | 'error', message?: string) => void;
  onCounts?: (counts: SyncStatusCounts) => void;
  onRemoteUpdate?: (info: { kind: 'kv' | 'upload'; key: string }) => void;
  onSyncedAt?: (ts: number) => void;
}

interface SheetPullResponse {
  ok?: boolean;
  error?: string;
  kv?: Record<string, { value?: unknown; updatedAt?: string }>;
  uploads?: Record<string, { record?: unknown; updatedAt?: string }>;
  syncedAt?: string;
}

interface SheetPostResponse {
  ok?: boolean;
  error?: string;
  updatedAt?: string;
}

// ─── Hashing & Meta Helpers ───
async function sha256Hex(input: string): Promise<string> {
  try {
    if (globalThis.crypto?.subtle) {
      const bytes = new TextEncoder().encode(input);
      const buf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback hash below
  }
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

export function isSyncedKvKey(key: string): boolean {
  return KV_KEY_PATTERN.test(key) && key.length <= 200;
}

function isValidUploadRecord(raw: unknown): raw is LocalUploadRecord {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return Array.isArray(obj.rows) && typeof obj.type === 'string' && typeof obj.area === 'string';
}

function readLocalSyncMeta(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(SYNC_META_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeLocalSyncMeta(key: string, hash: string | null): void {
  try {
    const meta = readLocalSyncMeta();
    if (hash === null) {
      delete meta[key];
    } else {
      meta[key] = hash;
    }
    window.localStorage.setItem(SYNC_META_KEY, JSON.stringify(meta));
  } catch {
    // Ignore storage errors
  }
}

function getLocalAccountCount(): number {
  try {
    const raw = window.localStorage.getItem('ts.accs');
    if (!raw) return 0;
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.length : 0;
  } catch {
    return 0;
  }
}

function readAllLocalKvEntries(): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = [];
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k || !isSyncedKvKey(k)) continue;
      const v = window.localStorage.getItem(k);
      if (v !== null) out.push({ key: k, value: v });
    }
  } catch {
    // Ignore storage access errors
  }
  return out;
}

// ─── Local IndexedDB ('tsdb' / 's') Helpers ───
function openLocalTsdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const idb = req.result;
      if (!idb.objectStoreNames.contains(IDB_STORE)) {
        idb.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readAllLocalUploads(): Promise<Array<{ key: string; record: LocalUploadRecord }>> {
  const idb = await openLocalTsdb();
  return new Promise((resolve, reject) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const keysReq = store.getAllKeys();
      const valsReq = store.getAll();
      tx.oncomplete = () => {
        const keys = keysReq.result || [];
        const vals = valsReq.result || [];
        const out: Array<{ key: string; record: LocalUploadRecord }> = [];
        for (let i = 0; i < keys.length; i++) {
          const k = String(keys[i] ?? '');
          const v = vals[i];
          if (k && isValidUploadRecord(v)) {
            out.push({ key: k, record: v });
          }
        }
        resolve(out);
      };
      tx.onerror = () => reject(tx.error);
    } catch (err) {
      reject(err);
    }
  });
}

async function readLocalUploadByKey(key: string): Promise<LocalUploadRecord | null> {
  const idb = await openLocalTsdb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(key);
    tx.oncomplete = () => {
      const v = req.result;
      resolve(isValidUploadRecord(v) ? v : null);
    };
    tx.onerror = () => reject(tx.error);
  });
}

async function putLocalUpload(key: string, record: LocalUploadRecord): Promise<void> {
  const idb = await openLocalTsdb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(record, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ─── Google Apps Script HTTP Helpers ───
async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, redirect: 'follow' });
  } finally {
    window.clearTimeout(timer);
  }
}

function mapScriptError(errCode?: string): string {
  if (errCode === 'UNAUTHORIZED') {
    return 'Sai mã bảo mật SYNC_SECRET. Hãy kiểm tra lại Script Properties trên Google Sheet.';
  }
  return `Lỗi Google Sheet: ${errCode || 'không xác định'}`;
}

async function parseJsonSafe<T>(res: Response): Promise<T> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(
      'Chưa nhận được JSON từ Google Sheet. Hãy kiểm tra mục "Ai có quyền truy cập" là "Bất kỳ ai" khi triển khai Apps Script.'
    );
  }
}

async function sheetPullAll(): Promise<SheetPullResponse> {
  const url = new URL(SHEET_URL);
  url.searchParams.set('action', 'pullAll');
  url.searchParams.set('_ts', String(Date.now()));
  if (SHEET_TOKEN) {
    url.searchParams.set('token', SHEET_TOKEN);
  }
  const res = await fetchWithTimeout(url.toString(), { method: 'GET' }, 45_000);
  if (!res.ok) {
    throw new Error(`Không kết nối được Google Sheet (HTTP ${res.status}).`);
  }
  const data = await parseJsonSafe<SheetPullResponse>(res);
  if (!data.ok) {
    throw new Error(mapScriptError(data.error));
  }
  return data;
}

async function sheetPost(payload: Record<string, unknown>, timeoutMs = 45_000): Promise<SheetPostResponse> {
  const body = SHEET_TOKEN ? { ...payload, token: SHEET_TOKEN } : payload;
  // text/plain keeps POST a CORS simple request so Google Apps Script accepts it without preflight
  const res = await fetchWithTimeout(
    SHEET_URL,
    {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
    },
    timeoutMs
  );
  if (!res.ok) {
    throw new Error(`Không lưu được lên Google Sheet (HTTP ${res.status}).`);
  }
  const data = await parseJsonSafe<SheetPostResponse>(res);
  if (!data.ok) {
    throw new Error(mapScriptError(data.error));
  }
  return data;
}

// ─── Google Sheet Sync Engine (singleton per tab, zero Google Sign-In required) ───
export class SheetSyncEngine {
  private callbacks: SheetSyncCallbacks = {};
  private started = false;
  private isApplyingRemote = false;
  private flushing = false;
  private polling = false;

  private lastKvHash = new Map<string, string>();
  private lastUploadHash = new Map<string, string>();
  private pendingKv = new Map<string, { op: 'set' | 'del'; value?: string }>();
  private pendingUploads = new Map<string, { op: 'put' | 'del' }>();
  private earlyDirtyKv = new Set<string>();
  private earlyDirtyUploads = new Set<string>();

  private flushTimer: number | null = null;
  private pollTimer: number | null = null;
  private hookCleanups: Array<() => void> = [];
  private lifecycleBound = false;

  setCallbacks(callbacks: SheetSyncCallbacks): void {
    this.callbacks = callbacks;
  }

  private emitStatus(state: 'idle' | 'syncing' | 'synced' | 'error', message?: string): void {
    this.callbacks.onStatus?.(state, message);
  }

  private emitCounts(): void {
    this.callbacks.onCounts?.({
      kvCount: this.lastKvHash.size,
      uploadCount: this.lastUploadHash.size,
      accountCount: getLocalAccountCount(),
      reportLabels: [...this.lastUploadHash.keys()].sort().slice(0, 20),
    });
  }

  private bindLifecycle(): void {
    if (this.lifecycleBound) return;
    this.lifecycleBound = true;

    const flushNow = () => {
      if (this.pendingKv.size > 0 || this.pendingUploads.size > 0) {
        void this.flushPending();
      }
    };
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('online', () => {
      flushNow();
      void this.pollRemote();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      } else if (document.visibilityState === 'visible') {
        void this.pollRemote();
      }
    });
  }

  async start(): Promise<{ kvApplied: number; uploadsApplied: number; pushedInitial: number }> {
    this.bindLifecycle();
    this.started = true;
    this.emitStatus('syncing', 'Đang kết nối Google Sheet...');

    let kvApplied = 0;
    let uploadsApplied = 0;
    let pushedInitial = 0;

    try {
      const localSyncMeta = readLocalSyncMeta();
      const localKvBeforePull = new Map<string, { value: string; hash: string }>();
      for (const item of readAllLocalKvEntries()) {
        localKvBeforePull.set(item.key, {
          value: item.value,
          hash: await sha256Hex(item.value),
        });
      }

      const remote = await sheetPullAll();
      const remoteKv = remote.kv && typeof remote.kv === 'object' ? remote.kv : {};
      const remoteUploads = remote.uploads && typeof remote.uploads === 'object' ? remote.uploads : {};
      const remoteKvKeys = new Set<string>();
      const remoteUploadKeys = new Set<string>();

      // 1. Merge KV entries: previously-synced local edits win; fresh devices always accept Sheet data
      for (const key of Object.keys(remoteKv)) {
        if (!isSyncedKvKey(key)) continue;
        const entry = remoteKv[key];
        if (!entry || typeof entry.value !== 'string') continue;
        remoteKvKeys.add(key);

        const cloudValue = entry.value;
        const cloudHash = await sha256Hex(cloudValue);
        const localEntry = localKvBeforePull.get(key);
        const lastKnownCloudHash = localSyncMeta[key];
        const hasSyncedBefore = Boolean(lastKnownCloudHash);
        const editedLocally =
          hasSyncedBefore &&
          (this.earlyDirtyKv.has(key) || (Boolean(localEntry) && localEntry!.hash !== lastKnownCloudHash));

        if (editedLocally && localEntry) {
          await this.saveKvEntry(key, localEntry.value);
          pushedInitial++;
        } else {
          this.lastKvHash.set(key, cloudHash);
          writeLocalSyncMeta(key, cloudHash);
          if (window.localStorage.getItem(key) !== cloudValue) {
            this.isApplyingRemote = true;
            try {
              window.localStorage.setItem(key, cloudValue);
            } finally {
              this.isApplyingRemote = false;
            }
            kvApplied++;
          }
        }
      }

      // Push local-only KV keys that aren't in Google Sheet yet (e.g. first upload from primary device)
      for (const [key, entry] of localKvBeforePull) {
        if (!remoteKvKeys.has(key)) {
          await this.saveKvEntry(key, entry.value);
          pushedInitial++;
        }
      }
      this.earlyDirtyKv.clear();

      // 2. Merge IndexedDB uploads (File 71, File 70, Báo cáo tại thời điểm)
      for (const idbKey of Object.keys(remoteUploads)) {
        if (!idbKey || idbKey.length > 120) continue;
        const entry = remoteUploads[idbKey];
        if (!entry || !isValidUploadRecord(entry.record)) continue;
        remoteUploadKeys.add(idbKey);

        const cloudRecord = entry.record;
        const cloudHash = await sha256Hex(JSON.stringify(cloudRecord));
        const upMetaKey = '__up__' + idbKey;
        const hasLocalDirty = this.earlyDirtyUploads.has(idbKey);

        if (hasLocalDirty) {
          const localRec = await readLocalUploadByKey(idbKey).catch(() => null);
          if (localRec) {
            await this.saveUploadRecord(idbKey, localRec);
            pushedInitial++;
            continue;
          }
        }

        if (localSyncMeta[upMetaKey] !== cloudHash) {
          this.isApplyingRemote = true;
          try {
            await putLocalUpload(idbKey, cloudRecord);
          } finally {
            this.isApplyingRemote = false;
          }
          uploadsApplied++;
        }
        this.lastUploadHash.set(idbKey, cloudHash);
        writeLocalSyncMeta(upMetaKey, cloudHash);
      }

      const localUploads = await readAllLocalUploads().catch(() => []);
      for (const item of localUploads) {
        if (!remoteUploadKeys.has(item.key)) {
          await this.saveUploadRecord(item.key, item.record);
          pushedInitial++;
        }
      }
      this.earlyDirtyUploads.clear();

      this.startPolling();
      this.emitCounts();
      this.callbacks.onSyncedAt?.(Date.now());
      this.emitStatus('synced');
      return { kvApplied, uploadsApplied, pushedInitial };
    } catch (err) {
      this.startPolling();
      this.emitStatus('error', err instanceof Error ? err.message : 'Chưa kết nối được Google Sheet.');
      throw err;
    }
  }

  stop(): void {
    this.started = false;
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private startPolling(): void {
    if (this.pollTimer !== null) return;
    this.pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void this.pollRemote();
      }
    }, POLL_INTERVAL_MS);
  }

  private async pollRemote(): Promise<void> {
    if (!this.started || this.polling || this.flushing) return;
    if (this.pendingKv.size > 0 || this.pendingUploads.size > 0) return;

    this.polling = true;
    try {
      const res = await this.pullAllFromSheet();
      if (res.kvApplied > 0 || res.uploadsApplied > 0) {
        this.callbacks.onSyncedAt?.(Date.now());
        this.callbacks.onRemoteUpdate?.({
          kind: res.uploadsApplied > 0 ? 'upload' : 'kv',
          key: 'poll',
        });
      }
      this.emitStatus('synced');
    } catch {
      // Silent retry on next poll so transient drops don't spam error banners
    } finally {
      this.polling = false;
    }
  }

  detachHooks(): void {
    this.hookCleanups.forEach((fn) => fn());
    this.hookCleanups = [];
  }

  /**
   * Transparently observes localStorage (ts.*) and IndexedDB (tsdb/s) writes from
   * the untouched HTML iframe without modifying a single byte of the HTML file.
   */
  attachIframeHooks(iframeWin: Window): void {
    this.detachHooks();

    const engine = this;
    const winTyped = iframeWin as Window & {
      Storage?: typeof Storage;
      IDBObjectStore?: typeof IDBObjectStore;
    };
    const storageProto =
      (Object.getPrototypeOf(iframeWin.localStorage) as Storage | null) || winTyped.Storage?.prototype;
    const rawSetItem = storageProto?.setItem;
    const rawRemoveItem = storageProto?.removeItem;

    if (storageProto && rawSetItem && rawRemoveItem) {
      storageProto.setItem = function (this: Storage, key: string, value: string) {
        rawSetItem.call(this, key, value);
        try {
          if (this === iframeWin.localStorage && !engine.isApplyingRemote && isSyncedKvKey(String(key))) {
            const k = String(key);
            const v = String(value);
            if (!engine.started) engine.earlyDirtyKv.add(k);
            engine.queueKvWrite(k, v);
          }
        } catch {
          // Never break original HTML app
        }
      };

      storageProto.removeItem = function (this: Storage, key: string) {
        rawRemoveItem.call(this, key);
        try {
          if (this === iframeWin.localStorage && !engine.isApplyingRemote && isSyncedKvKey(String(key))) {
            const k = String(key);
            if (!engine.started) engine.earlyDirtyKv.add(k);
            engine.queueKvDelete(k);
          }
        } catch {
          // Ignore
        }
      };
    }

    const idbProto = winTyped.IDBObjectStore?.prototype;
    let rawPut: IDBObjectStore['put'] | null = null;
    let rawDel: IDBObjectStore['delete'] | null = null;

    if (idbProto) {
      rawPut = idbProto.put;
      rawDel = idbProto.delete;

      idbProto.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
        const req = rawPut!.call(this, value, key);
        try {
          if (
            !engine.isApplyingRemote &&
            this.name === IDB_STORE &&
            this.transaction?.db?.name === IDB_NAME &&
            key !== undefined &&
            key !== null
          ) {
            const keyStr = String(key);
            req.addEventListener('success', () => {
              if (!engine.started) engine.earlyDirtyUploads.add(keyStr);
              engine.queueUploadWrite(keyStr);
            });
          }
        } catch {
          // Ignore
        }
        return req;
      };

      idbProto.delete = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
        const req = rawDel!.call(this, key);
        try {
          if (
            !engine.isApplyingRemote &&
            this.name === IDB_STORE &&
            this.transaction?.db?.name === IDB_NAME &&
            typeof key === 'string'
          ) {
            req.addEventListener('success', () => {
              if (!engine.started) engine.earlyDirtyUploads.add(key);
              engine.queueUploadDelete(key);
            });
          }
        } catch {
          // Ignore
        }
        return req;
      };
    }

    this.hookCleanups.push(() => {
      try {
        if (storageProto && rawSetItem && rawRemoveItem) {
          storageProto.setItem = rawSetItem;
          storageProto.removeItem = rawRemoveItem;
        }
        if (idbProto && rawPut && rawDel) {
          idbProto.put = rawPut;
          idbProto.delete = rawDel;
        }
      } catch {
        // Iframe may already be destroyed
      }
    });
  }

  private queueKvWrite(key: string, value: string): void {
    this.pendingKv.set(key, { op: 'set', value });
    this.scheduleFlush();
  }

  private queueKvDelete(key: string): void {
    this.pendingKv.set(key, { op: 'del' });
    this.scheduleFlush();
  }

  private queueUploadWrite(key: string): void {
    this.pendingUploads.set(key, { op: 'put' });
    this.scheduleFlush();
  }

  private queueUploadDelete(key: string): void {
    this.pendingUploads.set(key, { op: 'del' });
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
    }
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      void this.flushPending();
    }, 900);
  }

  private async flushPending(): Promise<void> {
    if (this.flushing) return;
    if (this.pendingKv.size === 0 && this.pendingUploads.size === 0) return;

    this.flushing = true;
    this.emitStatus('syncing', 'Đang tự động lưu lên Google Sheet...');

    const kvOps = new Map(this.pendingKv);
    const upOps = new Map(this.pendingUploads);
    this.pendingKv.clear();
    this.pendingUploads.clear();

    try {
      for (const [key, info] of kvOps) {
        if (info.op === 'set' && info.value !== undefined) {
          await this.saveKvEntry(key, info.value);
        } else if (info.op === 'del') {
          await this.deleteKvEntry(key);
        }
        kvOps.delete(key);
      }

      for (const [idbKey, info] of upOps) {
        if (info.op === 'put') {
          const rec = await readLocalUploadByKey(idbKey);
          if (rec) await this.saveUploadRecord(idbKey, rec);
        } else if (info.op === 'del') {
          await this.deleteUploadRecord(idbKey);
        }
        upOps.delete(idbKey);
      }

      this.emitCounts();
      this.callbacks.onSyncedAt?.(Date.now());
      this.emitStatus('synced');
    } catch (err) {
      // Re-queue unsent ops so brief offline drops never lose edits
      for (const [k, v] of kvOps) {
        if (!this.pendingKv.has(k)) this.pendingKv.set(k, v);
      }
      for (const [k, v] of upOps) {
        if (!this.pendingUploads.has(k)) this.pendingUploads.set(k, v);
      }
      this.emitStatus('error', err instanceof Error ? err.message : 'Chưa lưu được lên Google Sheet.');
    } finally {
      this.flushing = false;
      if (this.pendingKv.size > 0 || this.pendingUploads.size > 0) {
        this.scheduleFlush();
      }
    }
  }

  private async saveKvEntry(key: string, value: string): Promise<void> {
    if (!isSyncedKvKey(key)) return;
    const hash = await sha256Hex(value);
    if (this.lastKvHash.get(key) === hash) return;

    await sheetPost({
      action: 'pushKv',
      key,
      value,
      updatedBy: 'web-app',
    });

    this.lastKvHash.set(key, hash);
    writeLocalSyncMeta(key, hash);
  }

  private async deleteKvEntry(key: string): Promise<void> {
    if (!isSyncedKvKey(key)) return;
    await sheetPost({ action: 'deleteKv', key });
    this.lastKvHash.delete(key);
    writeLocalSyncMeta(key, null);
  }

  private async saveUploadRecord(idbKey: string, record: LocalUploadRecord): Promise<void> {
    const serialized = JSON.stringify(record);
    const hash = await sha256Hex(serialized);
    if (this.lastUploadHash.get(idbKey) === hash) return;

    await sheetPost(
      {
        action: 'pushUpload',
        idbKey,
        record,
        updatedBy: 'web-app',
      },
      90_000
    );

    this.lastUploadHash.set(idbKey, hash);
    writeLocalSyncMeta('__up__' + idbKey, hash);
  }

  private async deleteUploadRecord(idbKey: string): Promise<void> {
    await sheetPost({ action: 'deleteUpload', idbKey });
    this.lastUploadHash.delete(idbKey);
    writeLocalSyncMeta('__up__' + idbKey, null);
  }

  async pullAllFromSheet(): Promise<{ kvApplied: number; uploadsApplied: number }> {
    const remote = await sheetPullAll();
    const remoteKv = remote.kv && typeof remote.kv === 'object' ? remote.kv : {};
    const remoteUploads = remote.uploads && typeof remote.uploads === 'object' ? remote.uploads : {};
    let kvApplied = 0;
    let uploadsApplied = 0;

    for (const key of Object.keys(remoteKv)) {
      if (!isSyncedKvKey(key)) continue;
      const entry = remoteKv[key];
      if (!entry || typeof entry.value !== 'string') continue;

      const cloudValue = entry.value;
      const cloudHash = await sha256Hex(cloudValue);
      if (this.lastKvHash.get(key) === cloudHash && window.localStorage.getItem(key) === cloudValue) {
        continue;
      }

      this.lastKvHash.set(key, cloudHash);
      writeLocalSyncMeta(key, cloudHash);
      if (window.localStorage.getItem(key) !== cloudValue) {
        this.isApplyingRemote = true;
        try {
          window.localStorage.setItem(key, cloudValue);
        } finally {
          this.isApplyingRemote = false;
        }
        kvApplied++;
      }
    }

    for (const idbKey of Object.keys(remoteUploads)) {
      if (!idbKey || idbKey.length > 120) continue;
      const entry = remoteUploads[idbKey];
      if (!entry || !isValidUploadRecord(entry.record)) continue;

      const cloudRecord = entry.record;
      const cloudHash = await sha256Hex(JSON.stringify(cloudRecord));
      if (this.lastUploadHash.get(idbKey) === cloudHash) continue;

      this.isApplyingRemote = true;
      try {
        await putLocalUpload(idbKey, cloudRecord);
      } finally {
        this.isApplyingRemote = false;
      }
      this.lastUploadHash.set(idbKey, cloudHash);
      writeLocalSyncMeta('__up__' + idbKey, cloudHash);
      uploadsApplied++;
    }

    this.emitCounts();
    return { kvApplied, uploadsApplied };
  }

  async pushAllToSheet(): Promise<{ kvPushed: number; uploadsPushed: number }> {
    this.emitStatus('syncing', 'Đang lưu toàn bộ dữ liệu máy này lên Google Sheet...');
    let kvPushed = 0;
    let uploadsPushed = 0;

    try {
      const localKv = readAllLocalKvEntries();
      for (const item of localKv) {
        const before = this.lastKvHash.get(item.key);
        await this.saveKvEntry(item.key, item.value);
        if (this.lastKvHash.get(item.key) !== before) kvPushed++;
      }

      const localUploads = await readAllLocalUploads().catch(() => []);
      for (const item of localUploads) {
        const before = this.lastUploadHash.get(item.key);
        await this.saveUploadRecord(item.key, item.record);
        if (this.lastUploadHash.get(item.key) !== before) uploadsPushed++;
      }

      this.emitCounts();
      this.callbacks.onSyncedAt?.(Date.now());
      this.emitStatus('synced');
      return { kvPushed, uploadsPushed };
    } catch (err) {
      this.emitStatus('error', err instanceof Error ? err.message : 'Lỗi đẩy dữ liệu lên Google Sheet.');
      throw err;
    }
  }
}

export const sheetSync = new SheetSyncEngine();
