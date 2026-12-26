import { useEffect, useRef, type CSSProperties } from "react";
import { OBJECT_NAME_LIMIT } from "@eureka/contracts";

// A name, or a text on the canvas, being changed in place. Enter, Tab or a press elsewhere saves it and Escape leaves it; `onDone` gets null then.
export function NameInput({ name, label = "Name", limit = OBJECT_NAME_LIMIT, className = "name-input", style, onInput, onDone }: {
  readonly name: string;
  readonly label?: string;
  readonly limit?: number | undefined;
  readonly className?: string;
  readonly style?: CSSProperties;
  onInput?(text: string): void;
  onDone(text: string | null, byKey: boolean): void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const isDone = useRef(false);

  function finish(text: string | null, byKey = false): void {
    if (!isDone.current) {
      isDone.current = true;
      onDone(text, byKey);
    }
  }

  const finishRef = useRef(finish);

  useEffect(() => {
    finishRef.current = finish;
  });

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();

    // Before the press can select something else and take the field away.
    const saveOutside = (event: PointerEvent): void => {
      if (inputRef.current !== null && event.target !== inputRef.current) {
        finishRef.current(inputRef.current.value);
      }
    };

    window.addEventListener("pointerdown", saveOutside, true);
    return () => window.removeEventListener("pointerdown", saveOutside, true);
  }, []);

  return (
    <input
      ref={inputRef}
      className={className}
      style={style}
      type="text"
      aria-label={label}
      autoComplete="off"
      spellCheck={false}
      maxLength={limit}
      defaultValue={name}
      onInput={(event) => onInput?.(event.currentTarget.value)}
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();

        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          finish(event.key === "Enter" ? event.currentTarget.value : null, true);
        }
      }}
    />
  );
}
