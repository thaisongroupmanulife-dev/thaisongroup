import { useEffect, useRef, useState } from 'react';
import {
  Cloud,
  CloudOff,
  Download,
  Loader2,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { sheetSync, type SyncStatusCounts } from '../lib/sheetSync';

type SyncState = 'idle' | 'syncing' | 'synced' | 'error';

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
  const [syncState, setSyncState] = useState<SyncState>('syncing');
  const [statusMsg, setStatusMsg] = useState('');
  const [counts, setCounts] = useState<SyncStatusCounts>({
    kvCount: 0,
    uploadCount: 0,
    accountCount: 0,
    reportLabels: [],
  });
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [hasRemotePendingRefresh, setHasRemotePendingRefresh] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  useEffect(() => {
    sheetSync.setCallbacks({
      onStatus: (state, msg) => {
        setSyncState(state);
        if (msg !== undefined) setStatusMsg(msg);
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
    });

    let active = true;
    void sheetSync
      .start()
      .then((res) => {
        if (!active) return;
        if (res.kvApplied > 0 || res.uploadsApplied > 0) {
          onReloadIframeRef.current();
          setStatusMsg(
            `Đã đồng bộ mới từ Google Sheet: tải ${res.kvApplied} mục, ${res.uploadsApplied} báo cáo${res.pushedInitial > 0 ? ` và lưu lên ${res.pushedInitial} mục từ máy này` : ''}.`
          );
        } else if (res.pushedInitial > 0) {
          setStatusMsg(`Đã tự động lưu ${res.pushedInitial} mục từ máy này lên Google Sheet.`);
        } else {
          setStatusMsg('Dữ liệu đã đồng bộ mới nhất với Google Sheet.');
        }
      })
      .catch((err) => {
        if (!active) return;
        setSyncState('error');
        setStatusMsg(err instanceof Error ? err.message : 'Chưa kết nối được Google Sheet.');
      });

    return () => {
      active = false;
      sheetSync.stop();
      if (autoReloadTimerRef.current !== null) {
        window.clearTimeout(autoReloadTimerRef.current);
        autoReloadTimerRef.current = null;
      }
    };
  }, []);

  const handlePush = async () => {
    setBusyAction(true);
    try {
      const res = await sheetSync.pushAllToSheet();
      setStatusMsg(
        `Đã lưu lên Google Sheet: ${res.kvPushed} mục tài khoản/kế hoạch, ${res.uploadsPushed} báo cáo.`
      );
    } catch (err) {
      setSyncState('error');
      setStatusMsg(err instanceof Error ? err.message : 'Chưa lưu được lên Google Sheet.');
    } finally {
      setBusyAction(false);
    }
  };

  const handlePull = async () => {
    setBusyAction(true);
    try {
      setSyncState('syncing');
      const res = await sheetSync.pullAllFromSheet();
      setSyncState('synced');
      setLastSyncedAt(Date.now());
      setHasRemotePendingRefresh(false);
      onReloadIframe();
      setStatusMsg(
        `Đã cập nhật từ Google Sheet: ${res.kvApplied} mục, ${res.uploadsApplied} báo cáo mới.`
      );
    } catch (err) {
      setSyncState('error');
      setStatusMsg(err instanceof Error ? err.message : 'Không tải được dữ liệu mới từ Google Sheet.');
    } finally {
      setBusyAction(false);
    }
  };

  const badgeDotClass =
    syncState === 'synced'
      ? 'bg-emerald-400'
      : syncState === 'syncing'
        ? 'bg-amber-300 animate-pulse'
        : syncState === 'error'
          ? 'bg-rose-400'
          : 'bg-slate-400';

  const badgeLabel =
    syncState === 'syncing'
      ? 'Đang lưu Sheet...'
      : syncState === 'synced'
        ? 'Đã lưu Google Sheet'
        : syncState === 'error'
          ? 'Lỗi đồng bộ Sheet'
          : 'Google Sheet';

  return (
    <>
      {hasRemotePendingRefresh && !open && (
        <div className="fixed top-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-[#e0b255] bg-[#063b27]/95 px-4 py-2 text-xs text-[#f4f1e6] shadow-2xl backdrop-blur-sm">
          <span>Có dữ liệu mới từ Google Sheet</span>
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
        title="Đồng bộ tự động qua Google Sheet"
      >
        {syncState === 'syncing' ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e0b255]" />
        ) : syncState === 'error' ? (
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
            aria-label="Đồng bộ dữ liệu Google Sheet"
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-[#e0b255]/80 bg-[#063b27] p-5 text-[#f4f1e6] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cloud className="h-5 w-5 text-[#e0b255]" />
                <h2 className="text-base font-bold text-[#f0d69a]">Đồng bộ tự động Google Sheet</h2>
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
              cáo tại thời điểm) về Google Sheet trung tâm — <b>không cần đăng nhập Google</b> trên từng máy.
            </p>

            <div className="space-y-4">
              <div className="rounded-xl border border-[#e0b255]/30 bg-[#042a1c] p-3.5 text-xs">
                <div className="grid grid-cols-4 gap-1.5 text-center">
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
              </div>

              {statusMsg && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${
                    syncState === 'error'
                      ? 'border-rose-400/60 bg-rose-950/60 text-rose-100'
                      : 'border-emerald-400/40 bg-emerald-950/40 text-emerald-100'
                  }`}
                >
                  {statusMsg}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busyAction || syncState === 'syncing'}
                  onClick={handlePush}
                  className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#e0b255] px-3 py-2 text-xs font-bold text-[#08301f] hover:brightness-105 disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Lưu máy này lên Sheet</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction || syncState === 'syncing'}
                  onClick={handlePull}
                  className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#e0b255]/70 bg-[#042a1c] px-3 py-2 text-xs font-semibold text-[#f0d69a] hover:bg-white/10 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Tải mới từ Sheet</span>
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
            </div>
          </div>
        </div>
      )}
    </>
  );
}
