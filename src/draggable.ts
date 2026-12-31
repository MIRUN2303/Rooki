import { useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";

export interface DragRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DragBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/* clamp a popup's translation so its box stays inside the allowed rectangle */
export function clampTranslate(rect: DragRect, x: number, y: number, bounds: DragBounds): { x: number; y: number } {
  const maxLeft = Math.max(bounds.left, bounds.right - rect.width);
  const maxTop = Math.max(bounds.top, bounds.bottom - rect.height);
  const left = Math.min(maxLeft, Math.max(bounds.left, rect.left + x));
  const top = Math.min(maxTop, Math.max(bounds.top, rect.top + y));
  return { x: Math.round(left - rect.left), y: Math.round(top - rect.top) };
}

/* drag a floating popup by its body (buttons/inputs keep working normally) */
export function useDraggable<T extends HTMLElement = HTMLDivElement>(boundsSelector?: string) {
  const ref = useRef<T>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{
    id: number;
    sx: number;
    sy: number;
    ox: number;
    oy: number;
    rect: DragRect;
    bounds: DragBounds;
  } | null>(null);

  const onPointerDown = (e: ReactPointerEvent<T>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target || target.closest("button,a,input,textarea,select,[data-no-drag]")) return;
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const host = boundsSelector ? (el.closest(boundsSelector) as HTMLElement | null) : null;
    const hr = host?.getBoundingClientRect();
    const bounds: DragBounds = {
      left: Math.max(0, hr?.left ?? 0),
      top: Math.max(0, hr?.top ?? 0),
      right: Math.min(window.innerWidth, hr?.right ?? window.innerWidth),
      bottom: Math.min(window.innerHeight, hr?.bottom ?? window.innerHeight),
    };
    e.preventDefault();
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y, rect: r, bounds };
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* capture is best-effort */
    }
    setDragging(true);
  };

  const onPointerMove = (e: ReactPointerEvent<T>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const next = clampTranslate(d.rect, d.ox + (e.clientX - d.sx), d.oy + (e.clientY - d.sy), d.bounds);
    setPos(next);
  };

  const endDrag = (e: ReactPointerEvent<T>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    try {
      ref.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  return {
    ref,
    dragging,
    style: { transform: `translate3d(${pos.x}px, ${pos.y}px, 0)` } as CSSProperties,
    onPointerDown,
    onPointerMove,
    onPointerUp: endDrag,
    onPointerCancel: endDrag,
  };
}
