/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';

const SOURCE_HTML_URL = '/assets/aistudio/Thai_Son_Group_Business_Plan_2027_0595f231.html';
const ENHANCE_SCRIPT_URL = '/assets/aistudio/ts-enhancements.js?v=6';

export default function App() {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const handleLoad = useCallback(() => {
    setLoaded(true);

    try {
      const win = iframeRef.current?.contentWindow;
      const doc = iframeRef.current?.contentDocument;
      if (win) {
        (win as Window & { alert: (msg?: unknown) => void }).alert = (msg?: unknown) => {
          setNotice(String(msg ?? ''));
        };
      }
      // Attach runtime enhancement script without modifying the original HTML file
      if (doc && !doc.getElementById('ts-enhancements-script')) {
        const script = doc.createElement('script');
        script.id = 'ts-enhancements-script';
        script.src = ENHANCE_SCRIPT_URL;
        doc.body.appendChild(script);
      }
    } catch {
      // Ignore if browser blocks access
    }
  }, []);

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
    <main className="relative h-full w-full overflow-hidden bg-[#04301f]">
      <iframe
        ref={iframeRef}
        src={SOURCE_HTML_URL}
        title="Thái Sơn Group – PSM+ Business Plan 2027"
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
