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
  positive: 0xc8523a,
  negative: 0x3d6fb4,
  alpha: 0x97690f,
  ion: 0x6b5ca5,
  electricRegion: 0x0b7f91,
  magneticRegion: 0x6a4fb0,
  satellite: 0xe0a63c,
  wing: 0x3f74bd,
  neutron: 0x7d868a,
  planet: 0x4d9fd0,
} as const;
