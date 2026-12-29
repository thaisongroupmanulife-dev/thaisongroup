/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { CloudSyncWidget } from './components/CloudSyncWidget';
import { attachAntiInspect, attachNestedIframeGuards } from './lib/antiInspect';
import { sheetSync } from './lib/sheetSync';

const SOURCE_HTML_URL = '/assets/aistudio/Thai_Son_Group_Business_Plan_2027_d9d5b9c4.html';

export default function App() {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const frameCleanupRef = useRef<(() => void) | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastWarnAtRef = useRef<number>(0);

  const [iframeKey, setIframeKey] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [shieldToast, setShieldToast] = useState(false);

  const triggerShieldToast = useCallback(() => {
    const now = Date.now();
    if (now - lastWarnAtRef.current < 800) return;
    lastWarnAtRef.current = now;
    setShieldToast(true);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setShieldToast(false);
      toastTimerRef.current = null;
    }, 2200);
  }, []);

  const handleReloadIframe = useCallback(() => {
    setLoaded(false);
    setIframeKey((k) => k + 1);
  }, []);

  const shouldAutoReload = useCallback(() => {
    try {
      const doc = iframeRef.current?.contentDocument;
      if (!doc) return false;
      const homeEl = doc.getElementById('home');
      const dlgEl = doc.getElementById('dlg');
      if (!homeEl || homeEl.hidden) return false;
      if (dlgEl && !dlgEl.hidden) return false;
      const active = doc.activeElement;
      if (
        active &&
        (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    const detachOuter = attachAntiInspect(window, triggerShieldToast);
    return () => {
      detachOuter();
      sheetSync.detachHooks();
      if (frameCleanupRef.current) {
        frameCleanupRef.current();
        frameCleanupRef.current = null;
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [triggerShieldToast]);

  const handleLoad = useCallback(() => {
    setLoaded(true);

    if (frameCleanupRef.current) {
      frameCleanupRef.current();
      frameCleanupRef.current = null;
    }

    try {
      const win = iframeRef.current?.contentWindow;
      const doc = iframeRef.current?.contentDocument;
      if (win) {
        (win as Window & { alert: (msg?: unknown) => void }).alert = (msg?: unknown) => {
          setNotice(String(msg ?? ''));
        };
        // Transparently sync localStorage (ts.*) and IndexedDB (tsdb/s) directly to Google Sheet without modifying the HTML file
        sheetSync.attachIframeHooks(win);

        const detachFrame = attachAntiInspect(win, triggerShieldToast);
        const detachNested = doc ? attachNestedIframeGuards(doc, triggerShieldToast) : () => {};
        frameCleanupRef.current = () => {
          sheetSync.detachHooks();
          detachFrame();
          detachNested();
        };
      }
    } catch {
      // Ignore if browser blocks access
    }
  }, [triggerShieldToast]);

  useEffect(() => {
    if (!notice) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter') {
        setNotice(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [notice]);

  return (
    <main className="relative h-full w-full overflow-hidden bg-[#04301f] select-none">
      <iframe
        key={iframeKey}
        ref={iframeRef}
        src={SOURCE_HTML_URL}
        title="Thái Sơn Group – PSM+ Business Plan 2027"
        referrerPolicy="no-referrer"
        onLoad={handleLoad}
        className={`fixed inset-0 block h-full w-full border-0 bg-[#04301f] transition-opacity duration-200 ${
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {!loaded && (
        <div
          aria-live="polite"
          className="fixed inset-0 flex flex-col items-center justify-center gap-3 bg-[#04301f] text-[#f0d69a]"
        >
          <div className="h-9 w-9 animate-spin rounded-full border-2 border-[#e0b255]/30 border-t-[#e0b255]" />
          <p className="text-sm font-medium tracking-wide">
            Đang tải Vùng Thái Sơn – Business Plan 2027...
          </p>
        </div>
      )}

      <CloudSyncWidget onReloadIframe={handleReloadIframe} shouldAutoReload={shouldAutoReload} />

      {shieldToast && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed top-4 right-4 z-[60] rounded-lg border border-[#e0b255]/70 bg-[#063b27]/95 px-4 py-2.5 text-xs font-medium text-[#f0d69a] shadow-xl backdrop-blur-sm"
        >
          Nội dung được bảo vệ — không hỗ trợ xem hoặc lưu mã nguồn.
        </div>
      )}

      {notice !== null && (
        <div
          role="alertdialog"
          aria-modal="true"
          className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4"
          onClick={() => setNotice(null)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-[#e0b255] bg-[#063b27] p-5 text-[#f4f1e6] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="mb-2 text-base font-bold text-[#f0d69a]">Thông báo</h2>
            <p className="mb-4 text-sm leading-relaxed whitespace-pre-wrap">{notice}</p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="cursor-pointer rounded-md bg-[#e0b255] px-4 py-2 text-sm font-bold text-[#08301f] hover:brightness-105"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
