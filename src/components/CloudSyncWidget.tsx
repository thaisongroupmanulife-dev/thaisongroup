import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  Cloud,
  CloudOff,
  Download,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  cloudSync,
  listWorkspaceMembers,
  removeWorkspaceMember,
  resolveWorkspaceAccess,
  upsertWorkspaceMember,
  type SyncStatusCounts,
  type WorkspaceMemberRecord,
} from '../lib/cloudSync';
import { auth, googleProvider, testConnection } from '../lib/firebase';

type SyncState = 'idle' | 'syncing' | 'synced' | 'error' | 'unauthorized';

interface CloudSyncWidgetProps {
  onReloadIframe: () => void;
  shouldAutoReload?: () => boolean;
}

function formatTime(ts: number | null): string {
  if (!ts) return 'Chưa có';
  return new Date(ts).toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function CloudSyncWidget({ onReloadIframe, shouldAutoReload }: CloudSyncWidgetProps) {
  const autoReloadTimerRef = useRef<number | null>(null);
  const shouldAutoReloadRef = useRef(shouldAutoReload);
  const onReloadIframeRef = useRef(onReloadIframe);
  shouldAutoReloadRef.current = shouldAutoReload;
  onReloadIframeRef.current = onReloadIframe;

  const [open, setOpen] = useState(false);
  const [dismissedStartup, setDismissedStartup] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authorized, setAuthorized] = useState(false);

  const [syncState, setSyncState] = useState<SyncState>('idle');
  const [statusMsg, setStatusMsg] = useState('');
  const [counts, setCounts] = useState<SyncStatusCounts>({
    kvCount: 0,
    uploadCount: 0,
    accountCount: 0,
    reportLabels: [],
  });
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [hasRemotePendingRefresh, setHasRemotePendingRefresh] = useState(false);
  const [hasUnsyncedLocalWrite, setHasUnsyncedLocalWrite] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  // Admin member allowlist state
  const [members, setMembers] = useState<WorkspaceMemberRecord[]>([]);
  const [newEmail, setNewEmail] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newRegion, setNewRegion] = useState('');
  const [memberError, setMemberError] = useState('');
  const [memberLoading, setMemberLoading] = useState(false);

  const loadMembers = useCallback(async () => {
    setMemberLoading(true);
    try {
      const list = await listWorkspaceMembers();
      setMembers(list.sort((a, b) => a.email.localeCompare(b.email)));
    } catch {
      setMemberError('Không tải được danh sách thành viên.');
    } finally {
      setMemberLoading(false);
    }
  }, []);

  useEffect(() => {
    void testConnection();
    cloudSync.setCallbacks({
      onStatus: (state, msg) => {
        setSyncState(state);
        setStatusMsg(msg || '');
      },
      onCounts: (c) => setCounts(c),
      onSyncedAt: (ts) => setLastSyncedAt(ts),
      onRemoteUpdate: () => {
        if (shouldAutoReloadRef.current?.()) {
          if (autoReloadTimerRef.current !== null) {
            window.clearTimeout(autoReloadTimerRef.current);
          }
          autoReloadTimerRef.current = window.setTimeout(() => {
            autoReloadTimerRef.current = null;
            if (shouldAutoReloadRef.current?.()) {
              setHasRemotePendingRefresh(false);
              onReloadIframeRef.current();
            } else {
              setHasRemotePendingRefresh(true);
            }
          }, 350);
          return;
        }
        setHasRemotePendingRefresh(true);
      },
      onUnsyncedWrite: () => {
        setHasUnsyncedLocalWrite(true);
      },
    });
    return () => {
      if (autoReloadTimerRef.current !== null) {
        window.clearTimeout(autoReloadTimerRef.current);
        autoReloadTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      setMemberError('');
      setHasRemotePendingRefresh(false);

      if (!nextUser) {
        cloudSync.stop();
        setAuthorized(false);
        setIsAdmin(false);
        setSyncState('idle');
        setStatusMsg('');
        setMembers([]);
        setCounts({ kvCount: 0, uploadCount: 0, accountCount: 0, reportLabels: [] });
        return;
      }

      setSyncState('syncing');
      setStatusMsg('Đang kiểm tra quyền truy cập...');
      try {
        const access = await resolveWorkspaceAccess(nextUser);
        setAuthorized(access.authorized);
        setIsAdmin(access.isAdmin);
        if (!access.authorized) {
          cloudSync.stop();
          setSyncState('unauthorized');
          setStatusMsg(
            `Email ${access.email || ''} chưa được cấp quyền đồng bộ. Vui lòng nhờ Admin thêm vào danh sách.`
          );
          return;
        }

        const res = await cloudSync.start(nextUser, access.isAdmin);
        setHasUnsyncedLocalWrite(false);
        if (access.isAdmin) {
          void loadMembers();
        }
        if (res.kvApplied > 0 || res.uploadsApplied > 0) {
          onReloadIframe();
          setStatusMsg(
            `Đã đồng bộ mới: tải ${res.kvApplied} mục, ${res.uploadsApplied} báo cáo${res.pushedInitial > 0 ? ` và đẩy ${res.pushedInitial} mục mới từ máy này` : ''}.`
          );
        } else if (res.pushedInitial > 0) {
          setStatusMsg(`Đã tự động lưu ${res.pushedInitial} mục từ máy này lên đám mây.`);
        }
      } catch (err) {
        setSyncState('error');
        setStatusMsg(err instanceof Error ? err.message : 'Không thể kết nối đồng bộ đám mây.');
      }
    });
    return () => {
      unsub();
      cloudSync.stop();
    };
  }, [loadMembers, onReloadIframe]);

  const handleSignIn = async () => {
    setBusyAction(true);
    setStatusMsg('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code !== 'auth/popup-closed-by-user') {
        setSyncState('error');
        setStatusMsg('Đăng nhập Google chưa thành công. Vui lòng thử lại.');
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleSignOut = async () => {
    setBusyAction(true);
    try {
      cloudSync.stop();
      await signOut(auth);
      setOpen(false);
    } finally {
      setBusyAction(false);
    }
  };

  const handlePush = async () => {
    setBusyAction(true);
    try {
      const res = await cloudSync.pushAllToCloud();
      setStatusMsg(`Đã lưu lên đám mây: ${res.kvPushed} mục tài khoản/kế hoạch, ${res.uploadsPushed} báo cáo.`);
    } catch {
      setStatusMsg('Chưa lưu được lên đám mây. Vui lòng kiểm tra kết nối mạng.');
    } finally {
      setBusyAction(false);
    }
  };

  const handlePull = async () => {
    setBusyAction(true);
    try {
      setSyncState('syncing');
      const res = await cloudSync.pullAllFromCloud();
      setSyncState('synced');
      setLastSyncedAt(Date.now());
      setHasRemotePendingRefresh(false);
      onReloadIframe();
      setStatusMsg(`Đã cập nhật từ đám mây: ${res.kvApplied} mục, ${res.uploadsApplied} báo cáo mới.`);
    } catch {
      setSyncState('error');
      setStatusMsg('Không tải được dữ liệu mới từ đám mây.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !isAdmin) return;
    setMemberError('');
    const list = newEmail
      .split(/[\s,;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const unique = [...new Set(list)];
    if (unique.length === 0) {
      setMemberError('Vui lòng nhập ít nhất 1 email Google.');
      return;
    }
    try {
      let added = 0;
      const failed: string[] = [];
      for (const em of unique) {
        try {
          await upsertWorkspaceMember(user, {
            email: em,
            role: 'member',
            regionCode: unique.length === 1 ? newRegion : '',
            displayLabel: unique.length === 1 ? newLabel : '',
            active: true,
          });
          added++;
        } catch {
          failed.push(em);
        }
      }
      if (added > 0) {
        setNewEmail('');
        setNewLabel('');
        setNewRegion('');
        await loadMembers();
      }
      if (failed.length > 0) {
        setMemberError(`Email chưa hợp lệ hoặc lỗi: ${failed.join(', ')}`);
      }
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : 'Không thêm được email.');
    }
  };

  const handleToggleMember = async (m: WorkspaceMemberRecord) => {
    if (!user || !isAdmin) return;
    setMemberError('');
    try {
      await upsertWorkspaceMember(user, {
        email: m.email,
        role: m.role,
        regionCode: m.regionCode,
        displayLabel: m.displayLabel,
        active: !m.active,
      });
      await loadMembers();
    } catch {
      setMemberError('Không cập nhật được trạng thái thành viên.');
    }
  };

  const handleRemoveMember = async (email: string) => {
    if (!isAdmin) return;
    setMemberError('');
    try {
      await removeWorkspaceMember(email);
      await loadMembers();
    } catch {
      setMemberError('Không xóa được thành viên.');
    }
  };

  const badgeDotClass =
    syncState === 'synced'
      ? 'bg-emerald-400'
      : syncState === 'syncing'
        ? 'bg-amber-300 animate-pulse'
        : syncState === 'error' || syncState === 'unauthorized'
          ? 'bg-rose-400'
          : hasUnsyncedLocalWrite
            ? 'bg-amber-400 animate-pulse'
            : 'bg-slate-400';

  const badgeLabel =
    !authReady
      ? 'Đang kiểm tra...'
      : !user
        ? hasUnsyncedLocalWrite
          ? 'Chưa lưu lên mây!'
          : 'Lưu đám mây'
        : syncState === 'syncing'
          ? 'Đang lưu...'
          : syncState === 'synced'
            ? 'Đã lưu đám mây'
            : syncState === 'unauthorized'
              ? 'Chưa cấp quyền'
              : syncState === 'error'
                ? 'Lỗi đồng bộ'
                : 'Lưu đám mây';

  return (
    <>
      {authReady && !user && !dismissedStartup && !open && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/65 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Kết nối đồng bộ đám mây"
        >
          <div className="w-full max-w-md rounded-2xl border border-[#e0b255] bg-[#063b27] p-6 text-[#f4f1e6] shadow-2xl">
            <div className="mb-3 flex items-center gap-2.5">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#e0b255]/20 text-[#e0b255]">
                <Cloud className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[#f0d69a]">Kết nối lưu trữ chung nhiều máy</h2>
                <p className="text-xs text-[#b7cfc3]">Tự động lưu trên hệ thống đám mây vĩnh viễn</p>
              </div>
            </div>
            <p className="mb-4 text-xs leading-relaxed text-[#d6e4dd]">
              Đăng nhập Google <b>1 lần</b> trên thiết bị này để mọi tài khoản khu vực, kế hoạch PSM+, File 71, File 70
              và Báo cáo đều được <b>tự động lưu chung</b> — mở trên bất kỳ máy tính hay điện thoại nào cũng thấy đúng
              cùng một dữ liệu.
            </p>
            <button
              type="button"
              disabled={busyAction}
              onClick={handleSignIn}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#e0b255] px-4 py-3 text-sm font-bold text-[#08301f] transition hover:brightness-105 disabled:opacity-60"
            >
              {busyAction ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              <span>Đăng nhập Google để đồng bộ</span>
            </button>
            {statusMsg && (
              <p className="mt-3 rounded-lg border border-rose-400/50 bg-rose-950/60 px-3 py-2 text-xs text-rose-100">
                {statusMsg}
              </p>
            )}
            <button
              type="button"
              onClick={() => setDismissedStartup(true)}
              className="mt-3 w-full cursor-pointer py-1.5 text-center text-[11px] text-[#b7cfc3] underline-offset-2 hover:text-[#f0d69a] hover:underline"
            >
              Bỏ qua (chỉ lưu tạm trên máy này, máy khác sẽ không thấy)
            </button>
          </div>
        </div>
      )}

      {hasUnsyncedLocalWrite && !user && !open && dismissedStartup && (
        <div className="fixed right-4 bottom-16 z-40 flex max-w-xs items-center gap-2 rounded-lg border border-amber-400 bg-[#3a2605]/95 px-3 py-2 text-xs text-amber-100 shadow-xl backdrop-blur-sm">
          <span>Dữ liệu vừa nhập mới lưu trên máy này.</span>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="shrink-0 cursor-pointer rounded bg-[#e0b255] px-2 py-1 font-bold text-[#08301f] hover:brightness-105"
          >
            Bật đồng bộ
          </button>
        </div>
      )}

      {hasRemotePendingRefresh && !open && (
        <div className="fixed top-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-[#e0b255] bg-[#063b27]/95 px-4 py-2 text-xs text-[#f4f1e6] shadow-2xl backdrop-blur-sm">
          <span>Có dữ liệu mới từ thiết bị khác</span>
          <button
            type="button"
            onClick={() => {
              setHasRemotePendingRefresh(false);
              onReloadIframe();
            }}
            className="cursor-pointer rounded-full bg-[#e0b255] px-3 py-1 font-bold text-[#08301f] hover:brightness-105"
          >
            Làm mới ngay
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="fixed right-4 bottom-4 z-40 flex cursor-pointer items-center gap-2 rounded-full border border-[#e0b255]/80 bg-[#063b27]/95 px-3.5 py-2 text-xs font-semibold text-[#f0d69a] shadow-lg backdrop-blur-sm transition hover:border-[#e0b255] hover:bg-[#084c32]"
        title="Đồng bộ dữ liệu đám mây nhiều máy"
      >
        {syncState === 'syncing' ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e0b255]" />
        ) : syncState === 'error' || syncState === 'unauthorized' ? (
          <CloudOff className="h-3.5 w-3.5 text-rose-300" />
        ) : (
          <Cloud className="h-3.5 w-3.5 text-[#e0b255]" />
        )}
        <span className={`h-2 w-2 rounded-full ${badgeDotClass}`} />
        <span>{badgeLabel}</span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-end bg-black/50 p-4 sm:items-center sm:justify-center"
          onClick={() => setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Đồng bộ dữ liệu đám mây"
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-[#e0b255]/80 bg-[#063b27] p-5 text-[#f4f1e6] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cloud className="h-5 w-5 text-[#e0b255]" />
                <h2 className="text-base font-bold text-[#f0d69a]">Đồng bộ đám mây nhiều máy</h2>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Đóng"
                className="cursor-pointer rounded-md p-1 text-[#d6e4dd] hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mb-4 text-xs leading-relaxed text-[#d6e4dd]">
              Tự động lưu toàn bộ tài khoản khu vực, kế hoạch PSM+, lịch sử và các file Upload (File 71, File 70, Báo
              cáo tại thời điểm) lên đám mây để xem trên mọi điện thoại/máy tính.
            </p>

            {!user ? (
              <div className="space-y-3 rounded-xl border border-[#e0b255]/30 bg-[#042a1c] p-4">
                <p className="text-xs text-[#d6e4dd]">
                  Đăng nhập Google để bật tự động lưu và xem dữ liệu đồng bộ giữa nhiều thiết bị.
                </p>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={handleSignIn}
                  className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-[#e0b255] px-4 py-2.5 text-sm font-bold text-[#08301f] transition hover:brightness-105 disabled:opacity-60"
                >
                  {busyAction ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                  <span>Đăng nhập Google để đồng bộ</span>
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="rounded-xl border border-[#e0b255]/30 bg-[#042a1c] p-3.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-[#f0d69a]">{user.email}</div>
                      <div className="mt-0.5 text-[#b7cfc3]">
                        Vai trò: <b>{isAdmin ? 'Admin tổng' : authorized ? 'Thành viên đồng bộ' : 'Chưa cấp quyền'}</b>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleSignOut}
                      disabled={busyAction}
                      className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[#e0b255]/40 px-2 py-1 text-[11px] text-[#f0d69a] hover:bg-white/10"
                    >
                      <LogOut className="h-3 w-3" />
                      <span>Thoát</span>
                    </button>
                  </div>

                  {authorized && (
                    <>
                      <div className="mt-3 grid grid-cols-4 gap-1.5 border-t border-white/10 pt-2.5 text-center">
                        <div>
                          <div className="text-sm font-bold text-[#f0d69a]">{counts.accountCount}</div>
                          <div className="text-[10px] text-[#b7cfc3]">Tài khoản</div>
                        </div>
                        <div>
                          <div className="text-sm font-bold text-[#f0d69a]">{counts.kvCount}</div>
                          <div className="text-[10px] text-[#b7cfc3]">Dữ liệu KH</div>
                        </div>
                        <div>
                          <div className="text-sm font-bold text-[#f0d69a]">{counts.uploadCount}</div>
                          <div className="text-[10px] text-[#b7cfc3]">File Upload</div>
                        </div>
                        <div>
                          <div className="text-[11px] font-bold text-emerald-300">{formatTime(lastSyncedAt)}</div>
                          <div className="text-[10px] text-[#b7cfc3]">Lần lưu cuối</div>
                        </div>
                      </div>
                      {counts.reportLabels.length > 0 && (
                        <div className="mt-2 border-t border-white/10 pt-2 text-[10px] text-[#b7cfc3]">
                          Báo cáo đã đồng bộ:{' '}
                          <span className="text-[#f0d69a]">{counts.reportLabels.join(', ')}</span>
                        </div>
                      )}
                    </>
                  )}
                </div>

                {statusMsg && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${
                      syncState === 'error' || syncState === 'unauthorized'
                        ? 'border-rose-400/60 bg-rose-950/60 text-rose-100'
                        : 'border-emerald-400/40 bg-emerald-950/40 text-emerald-100'
                    }`}
                  >
                    {statusMsg}
                  </div>
                )}

                {authorized && (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={busyAction || syncState === 'syncing'}
                      onClick={handlePush}
                      className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#e0b255] px-3 py-2 text-xs font-bold text-[#08301f] hover:brightness-105 disabled:opacity-50"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>Lưu máy này lên mây</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction || syncState === 'syncing'}
                      onClick={handlePull}
                      className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#e0b255]/70 bg-[#042a1c] px-3 py-2 text-xs font-semibold text-[#f0d69a] hover:bg-white/10 disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Tải mới từ mây</span>
                    </button>
                    {hasRemotePendingRefresh && (
                      <button
                        type="button"
                        onClick={() => {
                          setHasRemotePendingRefresh(false);
                          onReloadIframe();
                          setOpen(false);
                        }}
                        className="col-span-2 flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-emerald-400/60 bg-emerald-900/50 px-3 py-2 text-xs font-semibold text-emerald-100 hover:bg-emerald-800/50"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Làm mới màn hình để xem dữ liệu mới</span>
                      </button>
                    )}
                  </div>
                )}

                {isAdmin && (
                  <div className="space-y-2.5 border-t border-white/15 pt-3">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-[#f0d69a]">
                      <Users className="h-4 w-4" />
                      <span>Danh sách email PSM+ được đồng bộ</span>
                    </div>
                    <p className="text-[11px] text-[#b7cfc3]">
                      Máy chủ trung tâm: <b>{BOOTSTRAP_ADMIN_EMAIL}</b>. Thêm 1 hoặc nhiều email Google của PSM+ (cách
                      nhau dấu phẩy hoặc xuống dòng) — khi họ đăng nhập Google trên máy bất kỳ, mọi dữ liệu sẽ tự lưu
                      thẳng về kho chung này.
                    </p>

                    <form onSubmit={handleAddMember} className="space-y-2">
                      <textarea
                        rows={2}
                        required
                        value={newEmail}
                        onChange={(e) => setNewEmail(e.target.value)}
                        placeholder="Dán 1 hoặc nhiều email Google PSM+&#10;vd: psm1@gmail.com, psm2@gmail.com"
                        className="w-full resize-none rounded-md border border-[#e0b255]/50 bg-white px-2.5 py-1.5 text-xs text-[#122] outline-none focus:border-[#e0b255]"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={newLabel}
                          onChange={(e) => setNewLabel(e.target.value)}
                          placeholder="Họ tên (khi thêm 1 người)"
                          className="rounded-md border border-[#e0b255]/50 bg-white px-2.5 py-1.5 text-xs text-[#122] outline-none focus:border-[#e0b255]"
                        />
                        <input
                          type="text"
                          value={newRegion}
                          onChange={(e) => setNewRegion(e.target.value)}
                          placeholder="Khu vực (vd: HCM16)"
                          className="rounded-md border border-[#e0b255]/50 bg-white px-2.5 py-1.5 text-xs text-[#122] outline-none focus:border-[#e0b255]"
                        />
                      </div>
                      <button
                        type="submit"
                        className="flex w-full cursor-pointer items-center justify-center gap-1 rounded-md bg-[#0a5c3c] px-3 py-1.5 text-xs font-semibold text-[#f0d69a] hover:bg-[#0d6f48]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Thêm email được phép đồng bộ</span>
                      </button>
                    </form>

                    {memberError && <p className="text-[11px] text-rose-300">{memberError}</p>}

                    <div className="max-h-40 space-y-1.5 overflow-y-auto">
                      {memberLoading ? (
                        <p className="text-[11px] text-[#b7cfc3]">Đang tải danh sách...</p>
                      ) : members.length === 0 ? (
                        <p className="text-[11px] text-[#b7cfc3]">Chưa thêm thành viên nào.</p>
                      ) : (
                        members.map((m) => (
                          <div
                            key={m.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#042a1c] px-2.5 py-1.5 text-[11px]"
                          >
                            <div className="min-w-0">
                              <div className="truncate font-medium text-[#f4f1e6]">{m.email}</div>
                              <div className="text-[10px] text-[#b7cfc3]">
                                {[m.displayLabel, m.regionCode].filter(Boolean).join(' • ') || 'Thành viên'}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleToggleMember(m)}
                                className={`cursor-pointer rounded px-2 py-0.5 text-[10px] font-semibold ${
                                  m.active
                                    ? 'bg-emerald-500/20 text-emerald-200'
                                    : 'bg-slate-600/30 text-slate-300'
                                }`}
                              >
                                {m.active ? 'Đang bật' : 'Đã khóa'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveMember(m.email)}
                                aria-label="Xóa thành viên"
                                className="cursor-pointer rounded p-1 text-rose-300 hover:bg-rose-950/50"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
