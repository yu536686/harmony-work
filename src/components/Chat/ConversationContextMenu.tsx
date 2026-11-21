import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

export interface ConversationMenuAction {
  label: string;
  run: () => void;
}

export default function ConversationContextMenu({ x, y, actions, onClose }: {
  x: number;
  y: number;
  actions: ConversationMenuAction[];
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = root.current;
    if (!menu) return;
    const priorFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 4))}px`;
    menu.querySelector("button")?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.contains(event.target)) onClose();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", onClose);
      if (menu.contains(document.activeElement)) priorFocus?.focus();
    };
  }, [x, y, onClose]);

  return createPortal(
    <div ref={root} className="conversation-context-menu" role="menu" aria-label="会话操作"
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "Tab") {
          event.preventDefault();
          onClose();
          return;
        }
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
        const index = buttons.findIndex((button) => button === document.activeElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
          : (index + step + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }}>
      {actions.map(({ label, run }) => (
        <button key={label} type="button" role="menuitem" onClick={() => { onClose(); run(); }}>
          {label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
