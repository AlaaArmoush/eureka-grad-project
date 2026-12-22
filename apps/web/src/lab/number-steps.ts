import { splitNumber } from "./length-units.js";

// Works out the text an Up or Down arrow press gives a number field, so every field steps the same way.

function decimalsIn(text: string): number {
  return /^[^e]*\.(\d+)/i.exec(text.trim())?.[1]?.length ?? 0;
}

// The text one arrow step away: the value's own last decimal is the step (a whole number steps by 1, 9.81 by 0.01), Shift steps ten times that.
// Null when the text is not a number. A step that would leave a field's range stops at its edge; a positive field steps in finer decimals instead of reaching 0.
export function steppedText(text: string, direction: 1 | -1, tenfold: boolean, rule: NumberRule | undefined, smallestStep: number | undefined): string | null {
  // Only the number itself steps; a power of ten and a unit stay as typed.
  const parts = splitNumber(text);
  const value = Number(parts?.mantissa);

  if (parts === undefined || !Number.isFinite(value)) {
    return null;
  }

  const baseStep = smallestStep ?? (rule === "unitInterval" ? 0.1 : 1);
  // Trailing zeros, as in 4.000, are not part of the value.
  const shownDecimals = decimalsIn(String(value));
  const startDecimals = Math.max(Math.min(shownDecimals, 3), decimalsIn(String(baseStep)));
  let next = value;

  for (let stepDecimals = startDecimals; stepDecimals <= startDecimals + 3; stepDecimals += 1) {
    next = Number((value + direction * 10 ** -stepDecimals * (tenfold ? 10 : 1)).toFixed(Math.min(Math.max(shownDecimals, stepDecimals), 12)));

    if (rule !== "positive" || next > 0) {
      break;
    }
  }

  if (rule === "positive" && next <= 0) {
    next = value;
  }

  if (rule === "nonnegative") {
    next = Math.max(next, 0);
  }

  if (rule === "unitInterval") {
    next = Math.min(Math.max(next, 0), 1);
  }

  return `${next}${parts.tail}`;
}

export type NumberRule = "finite" | "positive" | "nonnegative" | "unitInterval";
