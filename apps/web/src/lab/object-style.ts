export const cssColor = (color: number): string => `#${color.toString(16).padStart(6, "0")}`;

// A joint's colour on the canvas, for its swatch in the readouts.
export const jointColors = { rope: 0xd9a066, spring: 0xf27ca9, rod: 0x97a1b5, pin: 0xe94b67 } as const;
