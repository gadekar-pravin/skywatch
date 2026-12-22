import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';

interface InfoTipProps {
  /** Short topic name used for the button's accessible label ("About <label>"). */
  label: string;
  children: ReactNode;
}

const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 6;

const SUPPORTS_POPOVER =
  typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype;

function isTriggerClipped(btn: HTMLElement, btnRect: DOMRect): boolean {
  if (
    btnRect.bottom < 0 ||
    btnRect.top > window.innerHeight ||
    btnRect.right < 0 ||
    btnRect.left > window.innerWidth
  ) {
    return true;
  }
  let parent = btn.parentElement;
  while (parent && parent !== document.body) {
    const style = window.getComputedStyle(parent);
    const clipsY = style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'hidden';
    const clipsX = style.overflowX === 'auto' || style.overflowX === 'scroll' || style.overflowX === 'hidden';
    if (clipsY || clipsX) {
      const r = parent.getBoundingClientRect();
      if (clipsY && (btnRect.bottom <= r.top || btnRect.top >= r.bottom)) return true;
      if (clipsX && (btnRect.right <= r.left || btnRect.left >= r.right)) return true;
    }
    parent = parent.parentElement;
  }
  return false;
}

/** Top-layer `?` disclosure button backed by the native Popover API (`popover="auto"`),
 *  positioned via getBoundingClientRect() so it is never clipped by scrolling HUD panels. */
export function InfoTip({ label, children }: InfoTipProps) {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);

  const positionPanel = useCallback(() => {
    const btn = buttonRef.current;
    const panel = panelRef.current;
    if (!btn || !panel) return;

    const btnRect = btn.getBoundingClientRect();
    // Hide if the trigger has scrolled out of the viewport or a scrolling ancestor.
    if (isTriggerClipped(btn, btnRect)) {
      if (SUPPORTS_POPOVER) {
        try {
          panel.hidePopover();
        } catch {
          // already hidden
        }
      } else {
        setOpen(false);
      }
      return;
    }

    const panelRect = panel.getBoundingClientRect();
    const width = panelRect.width || 260;
    const height = panelRect.height || 80;

    // Horizontal: align with trigger start, clamped to viewport edges.
    let left = btnRect.left;
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    left = Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft);

    // Vertical: prefer below trigger; flip above if overflowing the bottom edge.
    let top = btnRect.bottom + TRIGGER_GAP;
    if (
      top + height > window.innerHeight - VIEWPORT_MARGIN &&
      btnRect.top - TRIGGER_GAP - height >= VIEWPORT_MARGIN
    ) {
      top = btnRect.top - TRIGGER_GAP - height;
    } else {
      const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
      top = Math.min(Math.max(VIEWPORT_MARGIN, top), maxTop);
    }

    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }, []);

  // Listen to native Popover API toggle events so React state & coordinates stay in sync.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || !SUPPORTS_POPOVER) return;

    // Hide during the brief instant before `toggle` positions the top-layer box.
    const onBeforeToggle = (ev: Event) => {
      if ((ev as ToggleEvent).newState === 'open') {
        panel.style.visibility = 'hidden';
      }
    };
    const onToggle = (ev: Event) => {
      const nextOpen = (ev as ToggleEvent).newState === 'open';
      setOpen(nextOpen);
      if (nextOpen) {
        positionPanel();
        panel.style.visibility = '';
      } else {
        panel.style.visibility = '';
      }
    };
    panel.addEventListener('beforetoggle', onBeforeToggle);
    panel.addEventListener('toggle', onToggle);
    return () => {
      panel.removeEventListener('beforetoggle', onBeforeToggle);
      panel.removeEventListener('toggle', onToggle);
    };
  }, [positionPanel]);

  // Keep open popover aligned on resize or ancestor scroll; handle fallback dismissal.
  useEffect(() => {
    if (!open) return;

    const onReposition = () => positionPanel();
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);

    if (SUPPORTS_POPOVER) {
      return () => {
        window.removeEventListener('resize', onReposition);
        window.removeEventListener('scroll', onReposition, true);
      };
    }

    positionPanel();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !panelRef.current?.contains(target) &&
        !buttonRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, positionPanel]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        popoverTarget={SUPPORTS_POPOVER ? id : undefined}
        onClick={SUPPORTS_POPOVER ? undefined : () => setOpen((v) => !v)}
        aria-label={`About ${label}`}
        aria-expanded={open}
        aria-controls={id}
        className="info-tip-btn"
      >
        <span aria-hidden="true">?</span>
      </button>
      <div
        ref={panelRef}
        id={id}
        popover={SUPPORTS_POPOVER ? 'auto' : undefined}
        hidden={!SUPPORTS_POPOVER && !open}
        className="info-tip-panel frost-float"
      >
        {children}
      </div>
    </>
  );
}
