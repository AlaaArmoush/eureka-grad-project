import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const EDGE_PIXELS = 8;

// A dropdown drawn by the app. A native <select> opens a list the browser draws in its own font, which no style can change.
// `name` adds the value to the form around it, like a native one.
export function Select({ options, value, defaultValue, name, id, label, text, disabled = false, onChange }: {
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly value?: string;
  readonly defaultValue?: string;
  readonly name?: string;
  readonly id?: string;
  // Read out when no <label> names the field.
  readonly label?: string;
  // Shown on the button in place of the chosen option.
  readonly text?: string;
  readonly disabled?: boolean;
  readonly onChange?: (value: string, form: HTMLFormElement | null) => void;
}) {
  const listId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const hiddenRef = useRef<HTMLInputElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const [chosen, setChosen] = useState(defaultValue ?? options[0]?.value ?? "");
  const [active, setActive] = useState<number | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number; width: number } | null>(null);
  const current = value ?? chosen;
  const currentIndex = Math.max(0, options.findIndex((option) => option.value === current));
  const open = active !== null && !disabled;

  // Under the button, or above it when the window ends first.
  useLayoutEffect(() => {
    const button = buttonRef.current?.getBoundingClientRect();
    const list = listRef.current?.getBoundingClientRect();

    if (!open || button === undefined || list === undefined) {
      setPlace(null);
      return;
    }

    const below = button.bottom + 4;
    setPlace({ left: Math.max(EDGE_PIXELS, Math.min(button.left, window.innerWidth - Math.max(list.width, button.width) - EDGE_PIXELS)), top: below + list.height + EDGE_PIXELS > window.innerHeight ? Math.max(EDGE_PIXELS, button.top - 4 - list.height) : below, width: button.width });
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const close = (event: Event) => { if (!(event.target instanceof Node && listRef.current?.contains(event.target))) setActive(null); };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  useEffect(() => {
    if (active !== null) {
      listRef.current?.children[active]?.scrollIntoView({ block: "nearest" });
    }
  }, [active]);

  function choose(index: number): void {
    const option = options[index];
    setActive(null);

    if (option === undefined || (option.value === current && text === undefined)) {
      return;
    }

    setChosen(option.value);

    // The form is read in onChange, before React draws the new value.
    if (hiddenRef.current !== null) {
      hiddenRef.current.value = option.value;
    }
    onChange?.(option.value, buttonRef.current?.form ?? null);
  }

  // The option that starts with the letters typed in quick succession.
  function typeAhead(letter: string, timeMilliseconds: number): void {
    const text = (timeMilliseconds - typed.current.at < 700 ? typed.current.text : "") + letter.toLowerCase();
    typed.current = { text, at: timeMilliseconds };
    const match = options.findIndex((option) => option.label.toLowerCase().startsWith(text));

    if (match >= 0) {
      setActive(match);
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        className="select"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        disabled={disabled}
        onClick={() => setActive(open ? null : currentIndex)}
        onBlur={() => setActive(null)}
        onKeyDown={(event) => {
          const from = active ?? currentIndex;

          if (event.ctrlKey || event.metaKey) {
            return;
          }

          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setActive(open ? Math.max(0, Math.min(options.length - 1, from + (event.key === "ArrowDown" ? 1 : -1))) : from);
          } else if (open && (event.key === "Home" || event.key === "End")) {
            event.preventDefault();
            setActive(event.key === "Home" ? 0 : options.length - 1);
          } else if (open && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            choose(from);
          } else if (open && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setActive(null);
          } else if (event.key.length === 1 && event.key !== " ") {
            typeAhead(event.key, event.timeStamp);
          }
        }}
      >
        {/* Every option takes part in the width, so choosing one never moves what is beside it. */}
        <span className="select-text">
          {text ?? options[currentIndex]?.label}
          {text === undefined && options.map((option) => <span key={option.value} aria-hidden="true">{option.label}</span>)}
        </span>
      </button>
      {name !== undefined && <input ref={hiddenRef} type="hidden" name={name} value={current} disabled={disabled} />}
      {open && createPortal(
        <ul ref={listRef} id={listId} className="select-list" role="listbox" style={{ left: place?.left ?? 0, top: place?.top ?? 0, minWidth: place?.width, visibility: place === null ? "hidden" : "visible" }} onPointerDown={(event) => event.preventDefault()}>
          {options.map((option, index) => (
            <li key={option.value} id={`${listId}-${index}`} role="option" aria-selected={index === currentIndex} data-active={index === active ? "" : undefined} onPointerMove={() => setActive(index)} onClick={() => choose(index)}>{option.label}</li>
          ))}
        </ul>,
        document.body,
      )}
    </>
  );
}
