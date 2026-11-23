import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";

export type ConversationMenuAction = {
  label: string;
  icon?: LucideIcon;
  danger?: boolean;
  disabled?: boolean;
} & ({ run: () => void; items?: never } | { items: ConversationMenuAction[]; run?: never });

export default function ConversationContextMenu({ x, y, actions, onClose }: {
  x: number;
  y: number;
  actions: ConversationMenuAction[];
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const focusOrigin = useRef<HTMLElement | null>(null);
  const [submenus, setSubmenus] = useState<Array<{ label: string; actions: ConversationMenuAction[] }>>([]);
  const active = submenus[submenus.length - 1];
  useLayoutEffect(() => {
    const menu = root.current;
    if (!menu) return;
    focusOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.contains(event.target)) onClose();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", onClose);
      if (menu.contains(document.activeElement)) focusOrigin.current?.focus();
    };
  }, [onClose]);

  useLayoutEffect(() => {
    const menu = root.current;
    if (!menu) return;
    menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 4))}px`;
    menu.querySelector<HTMLElement>("button:not([disabled])")?.focus();
  }, [x, y, actions, active]);

  return createPortal(
    <div ref={root} className="conversation-context-menu" role="menu" aria-label={active?.label ?? "会话操作"}
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "Tab") {
          event.preventDefault();
          onClose();
          return;
        }
        if (event.key === "ArrowLeft" && active) {
          event.preventDefault();
          setSubmenus(previous => previous.slice(0, -1));
          return;
        }
        if (event.key === "ArrowRight" && document.activeElement instanceof HTMLButtonElement
          && document.activeElement.hasAttribute("aria-haspopup")) {
          event.preventDefault();
          document.activeElement.click();
          return;
        }
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not([disabled])"));
        const index = buttons.findIndex((button) => button === document.activeElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
          : (index + step + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }}>
      {active && <button type="button" role="menuitem" onClick={() => setSubmenus(previous => previous.slice(0, -1))}>
        <ChevronLeft size={15} /> <span>{active.label}</span>
      </button>}
      {(active?.actions ?? actions).map(({ label, run, items, icon: Icon, danger, disabled }) => (
        <button key={label} type="button" role="menuitem" disabled={disabled} data-danger={danger || undefined}
          aria-haspopup={items ? "menu" : undefined} onClick={() => {
            if (items) setSubmenus(previous => [...previous, { label, actions: items }]);
            else { onClose(); run?.(); }
          }}>
          {Icon && <Icon size={15} aria-hidden="true" />} <span>{label}</span>
          {items && <ChevronRight size={14} aria-hidden="true" />}
        </button>
      ))}
    </div>,
    document.body,
  );
}
