const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable="true"], [contenteditable=""]';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof Node)) return false;
  const el = target instanceof Element ? target : target.parentElement;
  return Boolean(el && el.closest(EDITABLE_SELECTOR));
}

function isBlockedShortcut(e: KeyboardEvent): boolean {
  const key = (e.key || '').toLowerCase();
  const code = e.code || '';
  const mod = e.ctrlKey || e.metaKey;

  // F12 (DevTools)
  if (key === 'f12' || code === 'F12') return true;

  // Ctrl+Shift+I / J / C / K or Cmd+Option+I / J / C / K (Inspector / Console / Element picker)
  const devCombo = (e.ctrlKey && e.shiftKey) || (e.metaKey && e.altKey);
  if (devCombo && (key === 'i' || key === 'j' || key === 'c' || key === 'k')) return true;

  // Ctrl+U or Cmd+Option+U (View Source)
  if ((mod && key === 'u') || (e.metaKey && e.altKey && key === 'u')) return true;

  // Ctrl+S / Cmd+S (Save HTML page)
  if (mod && !e.shiftKey && !e.altKey && key === 's') return true;

  return false;
}

function silenceConsole(win: Window): void {
  if (!import.meta.env.PROD) return;
  try {
    const noop = () => {};
    const c = (win as Window & { console?: Console }).console;
    if (!c) return;
    (['log', 'debug', 'info', 'table', 'dir', 'dirxml', 'trace'] as const).forEach((m) => {
      try {
        c[m] = noop;
      } catch {
        // Ignore read-only console properties
      }
    });
  } catch {
    // Ignore cross-origin restrictions
  }
}

/**
 * Attaches non-invasive anti-inspection event listeners to a window/document.
 * Never modifies target HTML markup, application state, or business logic.
 */
export function attachAntiInspect(win: Window, onBlocked: () => void): () => void {
  let doc: Document;
  try {
    doc = win.document;
  } catch {
    return () => {};
  }

  silenceConsole(win);

  const onContextMenu = (e: MouseEvent) => {
    if (isEditableTarget(e.target)) return;
    e.preventDefault();
    onBlocked();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!isBlockedShortcut(e)) return;
    e.preventDefault();
    e.stopPropagation();
    onBlocked();
  };

  const onDragStart = (e: DragEvent) => {
    if (isEditableTarget(e.target)) return;
    e.preventDefault();
  };

  doc.addEventListener('contextmenu', onContextMenu, true);
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('dragstart', onDragStart, true);

  return () => {
    try {
      doc.removeEventListener('contextmenu', onContextMenu, true);
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('dragstart', onDragStart, true);
    } catch {
      // Document may already be torn down
    }
  };
}

/**
 * Observes a same-origin iframe document for nested iframes (e.g. #vf) and attaches
 * the same non-invasive listeners whenever they finish loading.
 */
export function attachNestedIframeGuards(rootDoc: Document, onBlocked: () => void): () => void {
  const cleanups = new Map<HTMLIFrameElement, () => void>();
  const boundLoad = new WeakSet<HTMLIFrameElement>();

  const guardFrame = (frame: HTMLIFrameElement) => {
    const bindWindow = () => {
      try {
        const w = frame.contentWindow;
        if (!w) return;
        const prev = cleanups.get(frame);
        if (prev) prev();
        cleanups.set(frame, attachAntiInspect(w, onBlocked));
      } catch {
        // Ignore cross-origin nested frames
      }
    };

    if (!boundLoad.has(frame)) {
      boundLoad.add(frame);
      frame.addEventListener('load', bindWindow);
    }
    bindWindow();
  };

  rootDoc.querySelectorAll('iframe').forEach((f) => guardFrame(f));

  const observer = new MutationObserver(() => {
    rootDoc.querySelectorAll('iframe').forEach((f) => guardFrame(f));
  });

  if (rootDoc.documentElement) {
    observer.observe(rootDoc.documentElement, { childList: true, subtree: true });
  }

  return () => {
    observer.disconnect();
    cleanups.forEach((fn) => fn());
    cleanups.clear();
  };
}
