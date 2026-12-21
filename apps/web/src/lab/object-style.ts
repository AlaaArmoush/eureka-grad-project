// The colours of the small object drawings in the library and the outline, close to those on the canvas.
export const cssColor = (color: number): string => `#${color.toString(16).padStart(6, "0")}`;

export const objectFills = {
  ball: 0xf36b3f,
  box: 0x8a63d2,
  ground: 0x66bd7d,
  platform: 0x32b6c7,
  ramp: 0xf5b82f,
  track: 0x5a6bc8,
  target: 0xd9503f,
  pulley: 0x8199b3,
  pin: 0xd4473b,
  rope: 0xa97a44,
  spring: 0x4777b8,
  rod: 0xa97a44,
} as const;
