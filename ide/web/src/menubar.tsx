import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

export interface MenuAction {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  run: () => void;
}

export interface Menu {
  label: string;
  items: (MenuAction | null)[];
}

export function MenuBar({ menus }: { menus: Menu[] }) {
  const id = useId();
  const bar = useRef<HTMLDivElement>(null);
  const triggers = useRef<(HTMLButtonElement | null)[]>([]);
  const popup = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const hoverOpened = useRef<number | undefined>(undefined);
  const pendingFocus = useRef<"first" | "last" | undefined>(undefined);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState<number>();

  function focusItem(edge: "first" | "last") {
    const items = popup.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    if (!items?.length) return;
    items[edge === "first" ? 0 : items.length - 1]?.focus();
  }

  useLayoutEffect(() => {
    if (pendingFocus.current) focusItem(pendingFocus.current);
    pendingFocus.current = undefined;
  }, [open]);

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (!bar.current?.contains(event.target as Node)) {
        window.clearTimeout(hoverTimer.current);
        setOpen(undefined);
      }
    }

    document.addEventListener("pointerdown", closeOutside);
    return () => {
      window.clearTimeout(hoverTimer.current);
      document.removeEventListener("pointerdown", closeOutside);
    };
  }, []);

  useEffect(() => {
    const index = open;
    if (index === undefined) return;
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      if (bar.current?.contains(document.activeElement)) triggers.current[index]?.focus();
      setOpen(undefined);
    };

    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [open]);

  function openMenu(index: number, focus?: "first" | "last") {
    window.clearTimeout(hoverTimer.current);
    hoverOpened.current = undefined;
    setActive(index);
    if (open === index) {
      if (focus) focusItem(focus);
      return;
    }
    pendingFocus.current = focus;
    setOpen(index);
  }

  function navigate(event: KeyboardEvent, index: number, inPopup: boolean) {
    const { key } = event;
    if (key === "ArrowLeft" || key === "ArrowRight") {
      const step = key === "ArrowRight" ? 1 : -1;
      const next = (index + step + menus.length) % menus.length;
      event.preventDefault();
      window.clearTimeout(hoverTimer.current);
      triggers.current[next]?.focus();
      if (open !== undefined) openMenu(next, inPopup ? "first" : undefined);
      return;
    }
    if (!inPopup && (key === "ArrowDown" || key === "ArrowUp")) {
      event.preventDefault();
      openMenu(index, key === "ArrowDown" ? "first" : "last");
      return;
    }
    if (inPopup && ["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) {
      const items = Array.from(popup.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const step = key === "ArrowDown" ? 1 : -1;
      event.preventDefault();
      if (key === "Home" || key === "End") focusItem(key === "Home" ? "first" : "last");
      else items[(current + step + items.length) % items.length]?.focus();
    }
  }

  return <div className="ide-menubar" role="menubar" aria-label="IDE menu" ref={bar}
    onPointerLeave={() => {
      window.clearTimeout(hoverTimer.current);
      if (hoverOpened.current !== undefined && !popup.current?.contains(document.activeElement)) {
        setOpen(undefined);
      }
    }}
    onBlur={({ relatedTarget }) => {
      if (relatedTarget && !bar.current?.contains(relatedTarget)) {
        window.clearTimeout(hoverTimer.current);
        setOpen(undefined);
      }
    }}>
    {menus.map(({ label, items }, index) => {
      const expanded = open === index;
      const triggerId = `${id}-trigger-${index}`;
      const popupId = `${id}-popup-${index}`;
      return <div className="ide-menu" role="none" key={label}>
        <button type="button" className="ide-menu-trigger" role="menuitem" id={triggerId}
          ref={(button) => { triggers.current[index] = button; }}
          tabIndex={active === index ? 0 : -1} aria-haspopup="menu" aria-expanded={expanded}
          aria-controls={expanded ? popupId : undefined} onFocus={() => setActive(index)}
          onPointerEnter={({ pointerType }) => {
            if (pointerType !== "mouse" || expanded) return;
            function openOnHover() {
              const focus = popup.current?.contains(document.activeElement) ? "first" : undefined;
              openMenu(index, focus);
              hoverOpened.current = index;
            }
            if (open !== undefined) openOnHover();
            else hoverTimer.current = window.setTimeout(openOnHover, 200);
          }}
          onPointerLeave={() => window.clearTimeout(hoverTimer.current)}
          onKeyDown={(event) => navigate(event, index, false)}
          onClick={({ detail }) => {
            window.clearTimeout(hoverTimer.current);
            if (expanded && hoverOpened.current !== index) setOpen(undefined);
            else openMenu(index, detail === 0 ? "first" : undefined);
          }}>{label}</button>
        {expanded && <div className="ide-menu-popup" role="menu" id={popupId} aria-labelledby={triggerId}
          ref={popup} onKeyDown={(event) => navigate(event, index, true)}>
          {items.map((item, position) => item
            ? <button type="button" role="menuitem" tabIndex={-1} aria-disabled={item.disabled || undefined}
              key={item.label} onClick={() => {
                if (item.disabled) return;
                triggers.current[index]?.focus();
                setOpen(undefined);
                item.run();
              }}>
              <span>{item.label}</span>{item.shortcut && <kbd>{item.shortcut}</kbd>}
            </button>
            : <div role="separator" key={position} />)}
        </div>}
      </div>;
    })}
  </div>;
}
