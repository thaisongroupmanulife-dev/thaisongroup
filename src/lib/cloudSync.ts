import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';

export const WORKSPACE_ID = 'thai_son_2027';
export const BOOTSTRAP_ADMIN_EMAIL = 'thaisongroupmanulife@gmail.com';
const IDB_NAME = 'tsdb';
const IDB_STORE = 's';

const KV_INLINE_MAX = 650_000;
const KV_CHUNK_SIZE = 550_000;
const KV_MAX_CHUNKS = 20;

const UPLOAD_CHUNK_MAX_ROWS = 80;
const UPLOAD_CHUNK_MAX_BYTES = 180_000;
const UPLOAD_MAX_CHUNKS = 200;

const KV_KEY_PATTERN = /^ts\.[a-zA-Z0-9_.\-]+$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface WorkspaceMemberRecord {
  id: string;
  workspaceId: string;
  email: string;
  role: 'admin' | 'member';
  regionCode: string;
  displayLabel: string;
  active: boolean;
}

export interface SyncStatusCounts {
  kvCount: number;
  uploadCount: number;
  accountCount: number;
  reportLabels: string[];
}

export interface LocalUploadRecord {
  type: string;
  area: string;
  date: string;
  file: string;
  h: string[];
  rows: Record<string, unknown>[];
}

export interface SyncCallbacks {
  onStatus?: (state: 'idle' | 'syncing' | 'synced' | 'error' | 'unauthorized', message?: string) => void;
  onCounts?: (counts: SyncStatusCounts) => void;
  onRemoteUpdate?: (info: { kind: 'kv' | 'upload'; key: string }) => void;
  onUnsyncedWrite?: () => void;
  onSyncedAt?: (ts: number) => void;
}

// ─── Deterministic ID & Hash Helpers ───
export function memberDocId(email: string): string {
  return 'm_' + email.trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
}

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
    // Fallback below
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

async function kvDocId(key: string): Promise<string> {
  const h = await sha256Hex(key);
  return 'k_' + h.slice(0, 32);
}

async function uploadDocId(idbKey: string): Promise<string> {
  const h = await sha256Hex(idbKey);
  return 'u_' + h.slice(0, 32);
}

export function isSyncedKvKey(key: string): boolean {
  return KV_KEY_PATTERN.test(key) && key.length <= 200;
}

const SYNC_META_KEY = '__ts_cloud_meta_v1__';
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

function deriveRegionScope(key: string): string {
  const m = /^ts\.r\.([A-Za-z0-9_\-]+)\./.exec(key);
  return m ? m[1].slice(0, 40) : 'ALL';
}

function sanitizePrimitive(val: unknown): string | number | boolean | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') return val.length > 5000 ? val.slice(0, 5000) : val;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'boolean') return val;
  return String(val).slice(0, 5000);
}

function sanitizeRow(raw: unknown): Record<string, unknown> {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof obj.a === 'string') out.a = obj.a.slice(0, 120);
  else out.a = sanitizePrimitive(obj.a);

  if (obj.n !== undefined) out.n = sanitizePrimitive(obj.n);
  if (Array.isArray(obj.p)) {
    out.p = obj.p.slice(0, 20).map((x) => String(x ?? '').slice(0, 120));
  }
  if (Array.isArray(obj.r)) {
    out.r = Array.from(obj.r, sanitizePrimitive);
  } else {
    out.r = [];
  }
  return out;
}

function chunkRowsForFirestore(rows: Record<string, unknown>[]): Record<string, unknown>[][] {
  const chunks: Record<string, unknown>[][] = [];
  let current: Record<string, unknown>[] = [];
  let currentBytes = 0;

  for (const row of rows) {
    const clean = sanitizeRow(row);
    const estBytes = JSON.stringify(clean).length + 32;
    if (
      current.length > 0 &&
      (current.length >= UPLOAD_CHUNK_MAX_ROWS || currentBytes + estBytes > UPLOAD_CHUNK_MAX_BYTES)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
      if (chunks.length >= UPLOAD_MAX_CHUNKS) break;
    }
    current.push(clean);
    currentBytes += estBytes;
  }
  if (current.length > 0 && chunks.length < UPLOAD_MAX_CHUNKS) {
    chunks.push(current);
  }
  return chunks;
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

export async function readAllLocalUploads(): Promise<Array<{ key: string; record: LocalUploadRecord }>> {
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
          const v = vals[i] as LocalUploadRecord | undefined;
          if (k && v && typeof v === 'object') {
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
    tx.oncomplete = () => resolve((req.result as LocalUploadRecord) ?? null);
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

async function deleteLocalUpload(key: string): Promise<void> {
  const idb = await openLocalTsdb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ─── LocalStorage Helpers ───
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

// ─── Workspace Auth & RBAC ───
export async function resolveWorkspaceAccess(
  user: User
): Promise<{ authorized: boolean; isAdmin: boolean; email: string }> {
  const email = (user.email || '').trim().toLowerCase();
  if (!user.emailVerified || !email) {
    return { authorized: false, isAdmin: false, email };
  }

  const wsRef = doc(db, 'workspaces', WORKSPACE_ID);

  if (email === BOOTSTRAP_ADMIN_EMAIL) {
    try {
      const wsSnap = await getDoc(wsRef);
      if (!wsSnap.exists()) {
        await setDoc(wsRef, {
          name: 'Thái Sơn Group – Business Plan 2027',
          ownerUid: user.uid,
          ownerEmail: email,
          syncVersion: 1,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      return { authorized: true, isAdmin: true, email };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `workspaces/${WORKSPACE_ID}`);
    }
  }

  const memId = memberDocId(email);
  const memPath = `workspaces/${WORKSPACE_ID}/members/${memId}`;
  try {
    const memSnap = await getDoc(doc(db, 'workspaces', WORKSPACE_ID, 'members', memId));
    if (!memSnap.exists()) {
      return { authorized: false, isAdmin: false, email };
    }
    const data = memSnap.data();
    const active = data.active === true && String(data.email || '').toLowerCase() === email;
    return {
      authorized: active,
      isAdmin: active && data.role === 'admin',
      email,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('permission')) {
      return { authorized: false, isAdmin: false, email };
    }
    handleFirestoreError(err, OperationType.GET, memPath);
  }
}

export async function listWorkspaceMembers(): Promise<WorkspaceMemberRecord[]> {
  const colPath = `workspaces/${WORKSPACE_ID}/members`;
  try {
    const q = query(
      collection(db, 'workspaces', WORKSPACE_ID, 'members'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        workspaceId: String(data.workspaceId || WORKSPACE_ID),
        email: String(data.email || ''),
        role: data.role === 'admin' ? 'admin' : 'member',
        regionCode: String(data.regionCode || ''),
        displayLabel: String(data.displayLabel || ''),
        active: data.active === true,
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, colPath);
  }
}

export async function upsertWorkspaceMember(
  actor: User,
  input: { email: string; role: 'admin' | 'member'; regionCode: string; displayLabel: string; active: boolean }
): Promise<void> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    throw new Error('Địa chỉ email Google không hợp lệ.');
  }
  const id = memberDocId(email);
  const path = `workspaces/${WORKSPACE_ID}/members/${id}`;
  const ref = doc(db, 'workspaces', WORKSPACE_ID, 'members', id);
  const regionCode = input.regionCode.trim().toUpperCase().slice(0, 40);
  const displayLabel = input.displayLabel.trim().slice(0, 120);

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        role: input.role,
        regionCode,
        displayLabel,
        active: input.active,
        updatedByUid: actor.uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        workspaceId: WORKSPACE_ID,
        email,
        role: input.role,
        regionCode,
        displayLabel,
        active: input.active,
        createdByUid: actor.uid,
        updatedByUid: actor.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function removeWorkspaceMember(email: string): Promise<void> {
  const id = memberDocId(email);
  const path = `workspaces/${WORKSPACE_ID}/members/${id}`;
  try {
    await deleteDoc(doc(db, 'workspaces', WORKSPACE_ID, 'members', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ─── Cloud Sync Engine (singleton per tab) ───
export class CloudSyncEngine {
  private user: User | null = null;
  private isAdmin = false;
  private isApplyingRemote = false;
  private unsubs: Unsubscribe[] = [];
  private callbacks: SyncCallbacks = {};

  private lastKvHash = new Map<string, string>();
  private lastUploadHash = new Map<string, string>();
  private pendingKvKeys = new Map<string, { op: 'set' | 'del'; value?: string }>();
  private pendingUploadKeys = new Map<string, { op: 'put' | 'del' }>();
  // Buffer edits entered before signing into Google so nothing is ever lost
  private preAuthDirtyKv = new Map<string, { op: 'set' | 'del'; value?: string }>();
  private preAuthDirtyUploads = new Map<string, { op: 'put' | 'del' }>();

  private flushTimer: number | null = null;
  private flushing = false;
  private hookCleanups: Array<() => void> = [];
  private lifecycleBound = false;

  setCallbacks(callbacks: SyncCallbacks): void {
    this.callbacks = callbacks;
  }

  private emitStatus(state: 'idle' | 'syncing' | 'synced' | 'error' | 'unauthorized', message?: string) {
    this.callbacks.onStatus?.(state, message);
  }

  private emitCounts() {
    this.callbacks.onCounts?.({
      kvCount: this.lastKvHash.size,
      uploadCount: this.lastUploadHash.size,
      accountCount: getLocalAccountCount(),
      reportLabels: [...this.lastUploadHash.keys()].sort().slice(0, 20),
    });
  }

  private get email(): string {
    return (this.user?.email || '').trim().toLowerCase();
  }

  private bindLifecycleFlush(): void {
    if (this.lifecycleBound) return;
    this.lifecycleBound = true;
    const flushNow = () => {
      if (this.user && (this.pendingKvKeys.size > 0 || this.pendingUploadKeys.size > 0)) {
        void this.flushPending();
      }
    };
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('online', () => {
      if (!this.user) return;
      flushNow();
      void this.pullAllFromCloud().then((res) => {
        if (res.kvApplied > 0 || res.uploadsApplied > 0) {
          this.callbacks.onRemoteUpdate?.({ kind: 'kv', key: 'reconnect' });
        }
      });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushNow();
    });
  }

  async start(
    user: User,
    isAdmin: boolean
  ): Promise<{ kvApplied: number; uploadsApplied: number; pushedInitial: number }> {
    this.stop();
    this.bindLifecycleFlush();
    this.user = user;
    this.isAdmin = isAdmin;
    this.emitStatus('syncing', 'Đang đồng bộ dữ liệu đám mây...');

    let kvApplied = 0;
    let uploadsApplied = 0;
    let pushedInitial = 0;

    try {
      // 1. Capture pre-auth dirty keys first and compute local hashes before pulling cloud
      const preDirtyKv = new Map(this.preAuthDirtyKv);
      this.preAuthDirtyKv.clear();
      const preDirtyUploads = new Map(this.preAuthDirtyUploads);
      this.preAuthDirtyUploads.clear();

      const localSyncMeta = readLocalSyncMeta();
      const localKvBeforePull = new Map<string, { value: string; hash: string }>();
      for (const item of readAllLocalKvEntries()) {
        localKvBeforePull.set(item.key, {
          value: item.value,
          hash: await sha256Hex(item.value),
        });
      }

      // 2. Pull cloud entries — skip overwriting keys that were edited locally on this device
      const kvSnap = await getDocs(
        query(
          collection(db, 'workspaces', WORKSPACE_ID, 'kv_entries'),
          where('workspaceId', '==', WORKSPACE_ID),
          limit(200)
        )
      ).catch((err) => handleFirestoreError(err, OperationType.LIST, `workspaces/${WORKSPACE_ID}/kv_entries`));

      const cloudKvKeys = new Set<string>();
      for (const d of kvSnap.docs) {
        const data = d.data();
        const key = String(data.key || '');
        const cloudHash = String(data.contentHash || '');
        if (!isSyncedKvKey(key) || !cloudHash) continue;
        cloudKvKeys.add(key);

        const localEntry = localKvBeforePull.get(key);
        const lastKnownCloudHash = localSyncMeta[key];
        const hasSyncedBefore = Boolean(lastKnownCloudHash);
        const editedLocally =
          hasSyncedBefore &&
          (preDirtyKv.has(key) || (Boolean(localEntry) && localEntry!.hash !== lastKnownCloudHash));

        if (editedLocally && localEntry) {
          // Local edit on a previously-synced device wins so unsynced work is never wiped
          await this.saveKvEntry(key, localEntry.value);
          pushedInitial++;
        } else if (await this.applyRemoteKvDoc(d.id, data)) {
          kvApplied++;
        } else {
          this.lastKvHash.set(key, cloudHash);
          writeLocalSyncMeta(key, cloudHash);
        }
      }

      // Push any local-only kv keys that don't exist in cloud yet
      for (const [key, entry] of localKvBeforePull) {
        if (!cloudKvKeys.has(key)) {
          await this.saveKvEntry(key, entry.value);
          pushedInitial++;
        }
      }

      // 3. Handle pre-auth deletions explicitly done by Admin on this session
      for (const [k, info] of preDirtyKv) {
        if (info.op === 'del' && this.isAdmin) {
          await this.deleteKvEntry(k);
        }
      }

      // 4. Sync IndexedDB uploads (File 71, File 70, Báo cáo tại thời điểm)
      const upSnap = await getDocs(
        query(
          collection(db, 'workspaces', WORKSPACE_ID, 'uploads'),
          where('workspaceId', '==', WORKSPACE_ID),
          limit(150)
        )
      ).catch((err) => handleFirestoreError(err, OperationType.LIST, `workspaces/${WORKSPACE_ID}/uploads`));

      const cloudUpKeys = new Set<string>();
      for (const d of upSnap.docs) {
        const data = d.data();
        const idbKey = String(data.idbKey || '');
        if (!idbKey) continue;
        cloudUpKeys.add(idbKey);
        if (preDirtyUploads.get(idbKey)?.op === 'put') {
          const rec = await readLocalUploadByKey(idbKey);
          if (rec) {
            await this.saveUploadRecord(idbKey, rec);
            pushedInitial++;
          }
        } else if (preDirtyUploads.get(idbKey)?.op === 'del') {
          await this.deleteUploadRecord(idbKey);
        } else if (await this.applyRemoteUploadDoc(d.id, data)) {
          uploadsApplied++;
        }
      }

      const localUploads = await readAllLocalUploads().catch(() => []);
      for (const item of localUploads) {
        if (!cloudUpKeys.has(item.key)) {
          await this.saveUploadRecord(item.key, item.record);
          pushedInitial++;
        }
      }

      this.startListeners();
      this.emitCounts();
      this.callbacks.onSyncedAt?.(Date.now());
      this.emitStatus('synced');
      return { kvApplied, uploadsApplied, pushedInitial };
    } catch (err) {
      this.emitStatus('error', err instanceof Error ? err.message : 'Lỗi đồng bộ dữ liệu.');
      throw err;
    }
  }

  stop(): void {
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.unsubs.forEach((fn) => fn());
    this.unsubs = [];
    this.pendingKvKeys.clear();
    this.pendingUploadKeys.clear();
    this.user = null;
    this.isAdmin = false;
  }

  detachHooks(): void {
    this.hookCleanups.forEach((fn) => fn());
    this.hookCleanups = [];
  }

  /**
   * Transparently observes localStorage and IndexedDB ('tsdb'/'s') writes from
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
      const patchedSetItem = function (this: Storage, key: string, value: string) {
        rawSetItem.call(this, key, value);
        try {
          if (this === iframeWin.localStorage && !engine.isApplyingRemote && isSyncedKvKey(String(key))) {
            const k = String(key);
            const v = String(value);
            if (engine.user) {
              engine.queueKvWrite(k, v);
            } else {
              engine.preAuthDirtyKv.set(k, { op: 'set', value: v });
              engine.callbacks.onUnsyncedWrite?.();
            }
          }
        } catch {
          // Ignore hook errors so original HTML app always continues working
        }
      };

      const patchedRemoveItem = function (this: Storage, key: string) {
        rawRemoveItem.call(this, key);
        try {
          if (this === iframeWin.localStorage && !engine.isApplyingRemote && isSyncedKvKey(String(key))) {
            const k = String(key);
            if (engine.user) {
              engine.queueKvDelete(k);
            } else {
              engine.preAuthDirtyKv.set(k, { op: 'del' });
              engine.callbacks.onUnsyncedWrite?.();
            }
          }
        } catch {
          // Ignore
        }
      };

      storageProto.setItem = patchedSetItem;
      storageProto.removeItem = patchedRemoveItem;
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
              if (engine.user) {
                engine.queueUploadWrite(keyStr);
              } else {
                engine.preAuthDirtyUploads.set(keyStr, { op: 'put' });
                engine.callbacks.onUnsyncedWrite?.();
              }
            });
          }
        } catch {
          // Ignore hook errors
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
              if (engine.user) {
                engine.queueUploadDelete(key);
              } else {
                engine.preAuthDirtyUploads.set(key, { op: 'del' });
                engine.callbacks.onUnsyncedWrite?.();
              }
            });
          }
        } catch {
          // Ignore hook errors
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
    this.pendingKvKeys.set(key, { op: 'set', value });
    this.scheduleFlush();
  }

  private queueKvDelete(key: string): void {
    this.pendingKvKeys.set(key, { op: 'del' });
    this.scheduleFlush();
  }

  private queueUploadWrite(key: string): void {
    this.pendingUploadKeys.set(key, { op: 'put' });
    this.scheduleFlush();
  }

  private queueUploadDelete(key: string): void {
    this.pendingUploadKeys.set(key, { op: 'del' });
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
    }
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      void this.flushPending();
    }, 1000);
  }

  private async flushPending(): Promise<void> {
    if (this.flushing || !this.user) return;
    if (this.pendingKvKeys.size === 0 && this.pendingUploadKeys.size === 0) return;

    this.flushing = true;
    this.emitStatus('syncing', 'Đang tự động lưu lên đám mây...');

    const kvOps = new Map(this.pendingKvKeys);
    const uploadOps = new Map(this.pendingUploadKeys);
    this.pendingKvKeys.clear();
    this.pendingUploadKeys.clear();

    try {
      for (const [key, info] of kvOps) {
        if (info.op === 'set' && info.value !== undefined) {
          await this.saveKvEntry(key, info.value);
        } else if (info.op === 'del' && this.isAdmin) {
          await this.deleteKvEntry(key);
        }
        kvOps.delete(key);
      }

      for (const [idbKey, info] of uploadOps) {
        if (info.op === 'put') {
          const rec = await readLocalUploadByKey(idbKey);
          if (rec) await this.saveUploadRecord(idbKey, rec);
        } else if (info.op === 'del') {
          await this.deleteUploadRecord(idbKey);
        }
        uploadOps.delete(idbKey);
      }

      this.emitCounts();
      this.callbacks.onSyncedAt?.(Date.now());
      this.emitStatus('synced');
    } catch (err) {
      // Re-queue unsent ops so brief Wi-Fi drops never lose user edits
      for (const [k, v] of kvOps) {
        if (!this.pendingKvKeys.has(k)) this.pendingKvKeys.set(k, v);
      }
      for (const [k, v] of uploadOps) {
        if (!this.pendingUploadKeys.has(k)) this.pendingUploadKeys.set(k, v);
      }
      this.emitStatus('error', err instanceof Error ? err.message : 'Chưa lưu được lên đám mây.');
    } finally {
      this.flushing = false;
      if (this.pendingKvKeys.size > 0 || this.pendingUploadKeys.size > 0) {
        this.scheduleFlush();
      }
    }
  }

  private async saveKvEntry(key: string, value: string): Promise<void> {
    if (!this.user || !isSyncedKvKey(key)) return;
    const contentHash = await sha256Hex(value);
    if (this.lastKvHash.get(key) === contentHash) return;

    const entryId = await kvDocId(key);
    const entryPath = `workspaces/${WORKSPACE_ID}/kv_entries/${entryId}`;
    const entryRef = doc(db, 'workspaces', WORKSPACE_ID, 'kv_entries', entryId);

    const needsChunking = value.length > KV_INLINE_MAX;
    const chunks: string[] = [];
    if (needsChunking) {
      for (let i = 0; i < value.length && chunks.length < KV_MAX_CHUNKS; i += KV_CHUNK_SIZE) {
        chunks.push(value.slice(i, i + KV_CHUNK_SIZE));
      }
    }

    try {
      const existingSnap = await getDoc(entryRef);
      const existingChunkSnap = existingSnap.exists()
        ? await getDocs(
            query(
              collection(db, 'workspaces', WORKSPACE_ID, 'kv_entries', entryId, 'chunks'),
              where('workspaceId', '==', WORKSPACE_ID),
              limit(KV_MAX_CHUNKS)
            )
          )
        : null;
      const existingChunkIds = new Set(existingChunkSnap ? existingChunkSnap.docs.map((d) => d.id) : []);

      const batch = writeBatch(db);
      if (existingSnap.exists()) {
        batch.update(entryRef, {
          value: needsChunking ? '' : value,
          chunkCount: chunks.length,
          contentHash,
          regionScope: deriveRegionScope(key),
          updatedByUid: this.user.uid,
          updatedByEmail: this.email,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(entryRef, {
          workspaceId: WORKSPACE_ID,
          key,
          value: needsChunking ? '' : value,
          chunkCount: chunks.length,
          contentHash,
          regionScope: deriveRegionScope(key),
          updatedByUid: this.user.uid,
          updatedByEmail: this.email,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      const keepChunkIds = new Set<string>();
      for (let i = 0; i < chunks.length; i++) {
        const cid = `c_${i}`;
        keepChunkIds.add(cid);
        const cRef = doc(db, 'workspaces', WORKSPACE_ID, 'kv_entries', entryId, 'chunks', cid);
        if (existingChunkIds.has(cid)) {
          batch.update(cRef, {
            data: chunks[i],
            updatedByUid: this.user.uid,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(cRef, {
            workspaceId: WORKSPACE_ID,
            index: i,
            data: chunks[i],
            updatedByUid: this.user.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      for (const oldId of existingChunkIds) {
        if (!keepChunkIds.has(oldId)) {
          batch.delete(doc(db, 'workspaces', WORKSPACE_ID, 'kv_entries', entryId, 'chunks', oldId));
        }
      }

      await batch.commit();
      this.lastKvHash.set(key, contentHash);
      writeLocalSyncMeta(key, contentHash);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, entryPath);
    }
  }

  private async deleteKvEntry(key: string): Promise<void> {
    if (!this.user || !this.isAdmin) return;
    const entryId = await kvDocId(key);
    const entryPath = `workspaces/${WORKSPACE_ID}/kv_entries/${entryId}`;
    const entryRef = doc(db, 'workspaces', WORKSPACE_ID, 'kv_entries', entryId);

    try {
      const snap = await getDoc(entryRef);
      if (!snap.exists()) {
        this.lastKvHash.delete(key);
        writeLocalSyncMeta(key, null);
        return;
      }
      const oldChunks = Number(snap.data().chunkCount || 0);
      const batch = writeBatch(db);
      for (let i = 0; i < oldChunks; i++) {
        batch.delete(doc(db, 'workspaces', WORKSPACE_ID, 'kv_entries', entryId, 'chunks', `c_${i}`));
      }
      batch.delete(entryRef);
      await batch.commit();
      this.lastKvHash.delete(key);
      writeLocalSyncMeta(key, null);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, entryPath);
    }
  }

  private async saveUploadRecord(idbKey: string, record: LocalUploadRecord): Promise<void> {
    if (!this.user) return;
    const rows = Array.isArray(record.rows) ? record.rows : [];
    const headers = Array.isArray(record.h)
      ? record.h.slice(0, 150).map((s) => String(s ?? '').slice(0, 200))
      : [];
    const fullSerialized = JSON.stringify({
      type: record.type,
      area: record.area,
      date: record.date,
      file: record.file,
      h: headers,
      rows,
    });
    // Full-content hash guarantees edits to any cell in any row trigger sync
    const contentHash = await sha256Hex(fullSerialized);
    if (this.lastUploadHash.get(idbKey) === contentHash) return;

    const uploadId = await uploadDocId(idbKey);
    const uploadPath = `workspaces/${WORKSPACE_ID}/uploads/${uploadId}`;
    const uploadRef = doc(db, 'workspaces', WORKSPACE_ID, 'uploads', uploadId);
    const rowChunks = chunkRowsForFirestore(rows);
    const pendingToken = 'pending_' + Date.now();

    try {
      const existingSnap = await getDoc(uploadRef);
      const existingChunkSnap = existingSnap.exists()
        ? await getDocs(
            query(
              collection(db, 'workspaces', WORKSPACE_ID, 'uploads', uploadId, 'chunks'),
              where('workspaceId', '==', WORKSPACE_ID),
              limit(UPLOAD_MAX_CHUNKS)
            )
          )
        : null;
      const existingChunkIds = new Set(existingChunkSnap ? existingChunkSnap.docs.map((d) => d.id) : []);

      // Mark doc as pending so other devices wait until ALL chunks are committed
      if (existingSnap.exists()) {
        await updateDoc(uploadRef, {
          contentHash: pendingToken,
          updatedByUid: this.user.uid,
          updatedByEmail: this.email,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(uploadRef, {
          workspaceId: WORKSPACE_ID,
          idbKey: idbKey.slice(0, 120),
          type: String(record.type ?? '').slice(0, 32) || 'unknown',
          area: String(record.area ?? '').slice(0, 64) || 'ALL',
          date: String(record.date ?? '').slice(0, 64),
          file: String(record.file ?? '').slice(0, 255),
          headers,
          rowCount: 0,
          chunkCount: 0,
          contentHash: pendingToken,
          updatedByUid: this.user.uid,
          updatedByEmail: this.email,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      // Upload all chunk documents first (safe batches of 5) using actual existence check
      const keepChunkIds = new Set<string>();
      const CHUNKS_PER_BATCH = 5;
      for (let start = 0; start < rowChunks.length; start += CHUNKS_PER_BATCH) {
        const batch = writeBatch(db);
        const end = Math.min(rowChunks.length, start + CHUNKS_PER_BATCH);
        for (let i = start; i < end; i++) {
          const cid = `c_${i}`;
          keepChunkIds.add(cid);
          const cRef = doc(db, 'workspaces', WORKSPACE_ID, 'uploads', uploadId, 'chunks', cid);
          if (existingChunkIds.has(cid)) {
            batch.update(cRef, {
              items: rowChunks[i],
              updatedByUid: this.user.uid,
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.set(cRef, {
              workspaceId: WORKSPACE_ID,
              index: i,
              items: rowChunks[i],
              updatedByUid: this.user.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        }
        await batch.commit();
      }

      // Remove surplus chunks if re-upload is smaller
      const staleIds = [...existingChunkIds].filter((id) => !keepChunkIds.has(id));
      for (let start = 0; start < staleIds.length; start += 20) {
        const batch = writeBatch(db);
        for (const oldId of staleIds.slice(start, start + 20)) {
          batch.delete(doc(db, 'workspaces', WORKSPACE_ID, 'uploads', uploadId, 'chunks', oldId));
        }
        await batch.commit();
      }

      // Final atomic publish commit so listeners only download complete datasets
      await updateDoc(uploadRef, {
        date: String(record.date ?? '').slice(0, 64),
        file: String(record.file ?? '').slice(0, 255),
        headers,
        rowCount: rows.length,
        chunkCount: rowChunks.length,
        contentHash,
        updatedByUid: this.user.uid,
        updatedByEmail: this.email,
        updatedAt: serverTimestamp(),
      });

      this.lastUploadHash.set(idbKey, contentHash);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, uploadPath);
    }
  }

  private async deleteUploadRecord(idbKey: string): Promise<void> {
    if (!this.user) return;
    const uploadId = await uploadDocId(idbKey);
    const uploadPath = `workspaces/${WORKSPACE_ID}/uploads/${uploadId}`;
    const uploadRef = doc(db, 'workspaces', WORKSPACE_ID, 'uploads', uploadId);

    try {
      const snap = await getDoc(uploadRef);
      if (!snap.exists()) {
        this.lastUploadHash.delete(idbKey);
        return;
      }
      const oldChunks = Number(snap.data().chunkCount || 0);
      const CHUNKS_PER_BATCH = 20;
      for (let start = 0; start < oldChunks; start += CHUNKS_PER_BATCH) {
        const batch = writeBatch(db);
        const end = Math.min(oldChunks, start + CHUNKS_PER_BATCH);
        for (let i = start; i < end; i++) {
          batch.delete(doc(db, 'workspaces', WORKSPACE_ID, 'uploads', uploadId, 'chunks', `c_${i}`));
        }
        await batch.commit();
      }
      await deleteDoc(uploadRef);
      this.lastUploadHash.delete(idbKey);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, uploadPath);
    }
  }

  private async applyRemoteKvDoc(entryId: string, data: Record<string, unknown>): Promise<boolean> {
    const key = String(data.key || '');
    const contentHash = String(data.contentHash || '');
    if (!isSyncedKvKey(key) || !contentHash) return false;
    if (this.lastKvHash.get(key) === contentHash) return false;

    const chunkCount = Number(data.chunkCount || 0);
    let fullValue = String(data.value ?? '');

    if (chunkCount > 0) {
      const chunksPath = `workspaces/${WORKSPACE_ID}/kv_entries/${entryId}/chunks`;
      const q = query(
        collection(db, 'workspaces', WORKSPACE_ID, 'kv_entries', entryId, 'chunks'),
        where('workspaceId', '==', WORKSPACE_ID),
        limit(KV_MAX_CHUNKS)
      );
      const chunkSnap = await getDocs(q).catch((err) => handleFirestoreError(err, OperationType.LIST, chunksPath));
      const sortedDocs = [...chunkSnap.docs].sort(
        (a, b) => Number(a.data().index || 0) - Number(b.data().index || 0)
      );
      fullValue = sortedDocs.map((d) => String(d.data().data ?? '')).join('');
    }

    const localPrev = window.localStorage.getItem(key);
    this.lastKvHash.set(key, contentHash);
    writeLocalSyncMeta(key, contentHash);
    if (localPrev === fullValue) return false;

    this.isApplyingRemote = true;
    try {
      window.localStorage.setItem(key, fullValue);
    } finally {
      this.isApplyingRemote = false;
    }
    return true;
  }

  private async applyRemoteUploadDoc(uploadId: string, data: Record<string, unknown>): Promise<boolean> {
    const idbKey = String(data.idbKey || '');
    const contentHash = String(data.contentHash || '');
    // Ignore in-flight uploads until all chunks are published
    if (!idbKey || !contentHash || contentHash.startsWith('pending_')) return false;
    if (this.lastUploadHash.get(idbKey) === contentHash) return false;

    const chunksPath = `workspaces/${WORKSPACE_ID}/uploads/${uploadId}/chunks`;
    const q = query(
      collection(db, 'workspaces', WORKSPACE_ID, 'uploads', uploadId, 'chunks'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(UPLOAD_MAX_CHUNKS)
    );
    const chunkSnap = await getDocs(q).catch((err) => handleFirestoreError(err, OperationType.LIST, chunksPath));
    const sortedDocs = [...chunkSnap.docs].sort(
      (a, b) => Number(a.data().index || 0) - Number(b.data().index || 0)
    );
    const rows: Record<string, unknown>[] = [];
    sortedDocs.forEach((d) => {
      const items = d.data().items;
      if (Array.isArray(items)) {
        for (const row of items) {
          if (row && typeof row === 'object') {
            rows.push(row as Record<string, unknown>);
          }
        }
      }
    });

    const record: LocalUploadRecord = {
      type: String(data.type || ''),
      area: String(data.area || ''),
      date: String(data.date || ''),
      file: String(data.file || ''),
      h: Array.isArray(data.headers) ? data.headers.map((x) => String(x ?? '')) : [],
      rows,
    };

    this.isApplyingRemote = true;
    try {
      await putLocalUpload(idbKey, record);
    } finally {
      this.isApplyingRemote = false;
    }
    this.lastUploadHash.set(idbKey, contentHash);
    return true;
  }

  async pullAllFromCloud(): Promise<{ kvApplied: number; uploadsApplied: number }> {
    const kvPath = `workspaces/${WORKSPACE_ID}/kv_entries`;
    const upPath = `workspaces/${WORKSPACE_ID}/uploads`;
    let kvApplied = 0;
    let uploadsApplied = 0;

    const kvSnap = await getDocs(
      query(
        collection(db, 'workspaces', WORKSPACE_ID, 'kv_entries'),
        where('workspaceId', '==', WORKSPACE_ID),
        limit(200)
      )
    ).catch((err) => handleFirestoreError(err, OperationType.LIST, kvPath));

    for (const d of kvSnap.docs) {
      if (await this.applyRemoteKvDoc(d.id, d.data())) {
        kvApplied++;
      }
    }

    const upSnap = await getDocs(
      query(
        collection(db, 'workspaces', WORKSPACE_ID, 'uploads'),
        where('workspaceId', '==', WORKSPACE_ID),
        limit(150)
      )
    ).catch((err) => handleFirestoreError(err, OperationType.LIST, upPath));

    for (const d of upSnap.docs) {
      if (await this.applyRemoteUploadDoc(d.id, d.data())) {
        uploadsApplied++;
      }
    }

    this.emitCounts();
    return { kvApplied, uploadsApplied };
  }

  async pushAllToCloud(): Promise<{ kvPushed: number; uploadsPushed: number }> {
    if (!this.user) return { kvPushed: 0, uploadsPushed: 0 };
    this.emitStatus('syncing', 'Đang lưu toàn bộ dữ liệu máy này lên đám mây...');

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

      if (this.isAdmin) {
        await updateDoc(doc(db, 'workspaces', WORKSPACE_ID), {
          syncVersion: increment(1),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      this.emitCounts();
      this.callbacks.onSyncedAt?.(Date.now());
      this.emitStatus('synced');
      return { kvPushed, uploadsPushed };
    } catch (err) {
      this.emitStatus('error', err instanceof Error ? err.message : 'Lỗi đẩy dữ liệu lên đám mây.');
      throw err;
    }
  }

  private startListeners(): void {
    const kvPath = `workspaces/${WORKSPACE_ID}/kv_entries`;
    const upPath = `workspaces/${WORKSPACE_ID}/uploads`;

    const kvQuery = query(
      collection(db, 'workspaces', WORKSPACE_ID, 'kv_entries'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(200)
    );
    this.unsubs.push(
      onSnapshot(
        kvQuery,
        (snapshot) => {
          snapshot.docChanges().forEach((change) => {
            const data = change.doc.data();
            const key = String(data.key || '');
            if (change.type === 'added' || change.type === 'modified') {
              const hash = String(data.contentHash || '');
              if (this.lastKvHash.get(key) === hash) return;
              void this.applyRemoteKvDoc(change.doc.id, data)
                .then((changed) => {
                  if (changed) {
                    this.emitCounts();
                    this.callbacks.onSyncedAt?.(Date.now());
                    this.callbacks.onRemoteUpdate?.({ kind: 'kv', key });
                  }
                })
                .catch((err) => {
                  this.emitStatus('error', err instanceof Error ? err.message : 'Lỗi tải dữ liệu mới.');
                });
            } else if (change.type === 'removed' && isSyncedKvKey(key)) {
              this.lastKvHash.delete(key);
              writeLocalSyncMeta(key, null);
              this.isApplyingRemote = true;
              try {
                window.localStorage.removeItem(key);
              } finally {
                this.isApplyingRemote = false;
              }
              this.emitCounts();
              this.callbacks.onRemoteUpdate?.({ kind: 'kv', key });
            }
          });
        },
        (error) => {
          this.emitStatus('error', 'Mất kết nối đồng bộ thời gian thực.');
          handleFirestoreError(error, OperationType.LIST, kvPath);
        }
      )
    );

    const upQuery = query(
      collection(db, 'workspaces', WORKSPACE_ID, 'uploads'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(150)
    );
    this.unsubs.push(
      onSnapshot(
        upQuery,
        (snapshot) => {
          snapshot.docChanges().forEach((change) => {
            const data = change.doc.data();
            const idbKey = String(data.idbKey || '');
            if (change.type === 'added' || change.type === 'modified') {
              const hash = String(data.contentHash || '');
              if (!hash || hash.startsWith('pending_') || this.lastUploadHash.get(idbKey) === hash) return;
              void this.applyRemoteUploadDoc(change.doc.id, data)
                .then((changed) => {
                  if (changed) {
                    this.emitCounts();
                    this.callbacks.onSyncedAt?.(Date.now());
                    this.callbacks.onRemoteUpdate?.({ kind: 'upload', key: idbKey });
                  }
                })
                .catch((err) => {
                  this.emitStatus('error', err instanceof Error ? err.message : 'Lỗi tải báo cáo mới.');
                });
            } else if (change.type === 'removed' && idbKey) {
              this.lastUploadHash.delete(idbKey);
              this.isApplyingRemote = true;
              void deleteLocalUpload(idbKey).finally(() => {
                this.isApplyingRemote = false;
                this.emitCounts();
                this.callbacks.onRemoteUpdate?.({ kind: 'upload', key: idbKey });
              });
            }
          });
        },
        (error) => {
          this.emitStatus('error', 'Mất kết nối đồng bộ báo cáo.');
          handleFirestoreError(error, OperationType.LIST, upPath);
        }
      )
    );
  }
}

export const cloudSync = new CloudSyncEngine();
