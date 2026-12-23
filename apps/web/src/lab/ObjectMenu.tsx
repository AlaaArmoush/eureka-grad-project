import { Fragment, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";

// One menu line: what it does, its shortcut, and whether it applies now. A disabled line stays visible so the menu keeps its shape.
export interface MenuAction {
  readonly label: string;
  readonly shortcut?: string;
  readonly disabled: boolean;
  readonly run: () => void;
  // Draw a divider above this line, to start a new group.
  readonly groupStart?: boolean;
  // A line that removes something is shown in red.
  readonly danger?: boolean;
}

interface ObjectMenuProps {
  readonly x: number;
  readonly y: number;
  readonly actions: readonly MenuAction[];
  readonly label?: string;
  // The button that opened the menu and closes it itself.
  readonly openerRef?: RefObject<HTMLElement | null>;
  onClose(): void;
}

// The canvas right-click menu, opened at the pointer, and the toolbar's list of sizes. A pick, Esc, a click elsewhere or leaving the window closes it.
export function ObjectMenu({ x, y, actions, label = "Object actions", openerRef, onClose }: ObjectMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  // Keep the whole menu inside the window, then focus its first usable line for the keyboard.
  useLayoutEffect(() => {
    const menu = menuRef.current;

    if (menu === null) {
      return;
    }

    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [x, y]);

  useEffect(() => {
    const closeOutside = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || (menuRef.current?.contains(event.target) !== true && openerRef?.current?.contains(event.target) !== true)) {
        onClose();
      }
    };

    // Esc is heard on the whole window: when every line is disabled, nothing inside the menu has focus.
    const closeOnEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };

    window.addEventListener("pointerdown", closeOutside, true);
    window.addEventListener("keydown", closeOnEscape, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", closeOutside, true);
      window.removeEventListener("keydown", closeOnEscape, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose, openerRef]);

  // Arrow keys move between the usable lines, wrapping round; Enter and Space press the focused one.
  function handleKeys(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }

    event.preventDefault();
    const lines = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const current = lines.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    lines[(current + step + lines.length) % lines.length]?.focus();
  }

  return (
    <div ref={menuRef} className="object-menu" role="menu" aria-label={label} style={{ left: x, top: y }} onKeyDown={handleKeys} onContextMenu={(event) => event.preventDefault()}>
      {actions.map((action) => (
        <Fragment key={action.label}>
          {action.groupStart === true && <div className="object-menu-divider" role="separator" />}
          <button
            type="button"
            role="menuitem"
            className={action.danger === true ? "is-danger" : undefined}
            disabled={action.disabled}
            onClick={() => {
              onClose();
              action.run();
            }}
          >
            <span>{action.label}</span>
            {action.shortcut !== undefined && <kbd>{action.shortcut}</kbd>}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
