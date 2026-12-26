import type { ReactNode, SVGProps } from "react";

// The interface icons, drawn like the logo: solid rounded shapes, a faded second part, and a ball where one fits.
type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & { readonly size?: number };

const line = { fill: "none", stroke: "currentColor", strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const solid = { stroke: "currentColor", strokeWidth: 2, strokeLinejoin: "round" } as const;
const faded = { opacity: .5 } as const;
const ball = (cx: number, cy: number, r: number) => <circle className="icon-ball" cx={cx} cy={cy} r={r} />;

const icon = (drawing: ReactNode) => function Icon({ size = 24, ...rest }: IconProps) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true" focusable="false" {...rest}>{drawing}</svg>;
};

export const LayoutDashboard = icon(<><rect x="3" y="3" width="8" height="10" rx="2.4" /><rect x="3" y="15" width="8" height="6" rx="2.4" {...faded} /><rect x="13" y="11.5" width="8" height="9.5" rx="2.4" />{ball(17, 6.2, 3.3)}</>);
export const PendulumStand = icon(<><path d="M4 20.6H20" {...line} strokeWidth="2.8" /><path d="M6.5 20V3.8H15.5" {...line} strokeWidth="2.6" /><path d="M15 5L17.6 10.5" {...line} strokeWidth="1.8" {...faded} />{ball(18.2, 13.4, 3.6)}</>);
export const FolderOpen = icon(<><path d="M3 9.2V6A2.4 2.4 0 0 1 5.4 3.6H7.6A2.4 2.4 0 0 1 10 6V9.2Z" {...faded} /><path d="M3 11H21V18A2.6 2.6 0 0 1 18.4 20.6H5.6A2.6 2.6 0 0 1 3 18Z" />{ball(15.8, 6, 3.2)}</>);
export const BookOpen = icon(<><path d="M2.5 10.2C5.5 9.2 8.7 9.6 11 11.2V20.8C8.7 19.4 5.5 19 2.5 19.8Z" /><path d="M21.5 10.2C18.5 9.2 15.3 9.6 13 11.2V20.8C15.3 19.4 18.5 19 21.5 19.8Z" {...faded} />{ball(12, 5.2, 3.1)}</>);
export const Trophy = icon(<><path d="M4.6 9.8H19.4A7.4 7.4 0 0 1 13.5 17V18.6H10.5V17A7.4 7.4 0 0 1 4.6 9.8Z" /><rect x="6.5" y="19.4" width="11" height="2.8" rx="1.4" {...faded} />{ball(12, 5, 3.3)}</>);
export const GraduationCap = icon(<><path d="M12 5L21 9.3L12 13.6L3 9.3Z" {...solid} /><path d="M6 13.3L12 16.2L18 13.3V16.5C16 19.3 8 19.3 6 16.5Z" {...faded} /><path d="M21 9.5V15" {...line} strokeWidth="1.8" />{ball(21, 17.6, 2.3)}</>);
export const Images = icon(<><path fillRule="evenodd" d="M5.6 3.5H18.4A2.6 2.6 0 0 1 21 6.1V17.9A2.6 2.6 0 0 1 18.4 20.5H5.6A2.6 2.6 0 0 1 3 17.9V6.1A2.6 2.6 0 0 1 5.6 3.5ZM5.4 5.9V13.5L8.6 10.8L18.6 18.1V5.9Z" />{ball(14.8, 9.2, 2.2)}</>);
export const Moon = icon(<path d="M20.5 14.2A8.8 8.8 0 1 1 9.8 3.5A7 7 0 0 0 20.5 14.2Z" />);
export const Sun = icon(<>{ball(12, 12, 4.6)}<path d="M12 2.6V3.6M12 20.4V21.4M2.6 12H3.6M20.4 12H21.4M5.4 5.4L6.1 6.1M17.9 17.9L18.6 18.6M5.4 18.6L6.1 17.9M17.9 6.1L18.6 5.4" {...line} /></>);
export const CircleHelp = icon(<><path d="M7.2 8.2A4.8 4.8 0 1 1 14.2 12.4C12.7 13.2 12 13.9 12 15.2" {...line} strokeWidth="3" />{ball(12, 20, 2)}</>);
export const Settings2 = icon(<><path d="M3.5 7.5H20.5M3.5 16.5H20.5" {...line} {...faded} />{ball(15.5, 7.5, 3.4)}{ball(8.5, 16.5, 3.4)}</>);
export const UserRound = icon(<>{ball(12, 7.6, 4.2)}<path d="M4.5 20.5C4.5 16.3 7.8 13.8 12 13.8S19.5 16.3 19.5 20.5Z" /></>);

export const Plus = icon(<path d="M12 5V19M5 12H19" {...line} strokeWidth="2.8" />);
export const Minus = icon(<path d="M5 12H19" {...line} strokeWidth="2.8" />);
export const X = icon(<path d="M6.5 6.5L17.5 17.5M17.5 6.5L6.5 17.5" {...line} strokeWidth="2.8" />);
export const Check = icon(<path d="M5 12.5L10 17.5L19.5 7" {...line} strokeWidth="3" />);
export const ChevronRight = icon(<path d="M9.5 6L15.5 12L9.5 18" {...line} strokeWidth="2.8" />);
export const ChevronDown = icon(<path d="M6 9.5L12 15.5L18 9.5" {...line} strokeWidth="2.8" />);
export const ChevronUp = icon(<path d="M6 14.5L12 8.5L18 14.5" {...line} strokeWidth="2.8" />);
export const ArrowLeft = icon(<path d="M19.5 12H5M11 5.5L4.5 12L11 18.5" {...line} strokeWidth="2.7" />);
export const ArrowRight = icon(<path d="M4.5 12H19M13 5.5L19.5 12L13 18.5" {...line} strokeWidth="2.7" />);

export const Play = icon(<path d="M7.5 5.2V18.8L18.5 12Z" {...solid} strokeWidth="3" />);
export const Pause = icon(<><rect x="5.5" y="4" width="4.8" height="16" rx="2.2" /><rect x="13.7" y="4" width="4.8" height="16" rx="2.2" /></>);
export const SkipForward = icon(<><path d="M5.5 6V18L14 12Z" {...solid} strokeWidth="2.6" /><rect x="17.3" y="4.5" width="3.2" height="15" rx="1.6" /></>);
export const SkipBack = icon(<><path d="M18.5 6V18L10 12Z" {...solid} strokeWidth="2.6" /><rect x="3.5" y="4.5" width="3.2" height="15" rx="1.6" /></>);
export const RotateCcw = icon(<><path d="M5.2 8.5A8 8 0 1 1 4 12.8" {...line} /><path d="M4 3.8V9.3H9.5Z" {...solid} /></>);
export const RefreshCw = icon(<><path d="M19.2 9.5A7.6 7.6 0 0 0 5.3 8.5M4.8 14.5A7.6 7.6 0 0 0 18.7 15.5" {...line} /><path d="M20 4.5V9.8H14.7ZM4 19.5V14.2H9.3Z" {...solid} /></>);
export const Undo2 = icon(<><path d="M7 9H14.5A5 5 0 0 1 14.5 19H10.5" {...line} /><path d="M8.5 4.5V13.5L3.8 9Z" {...solid} /></>);
export const Redo2 = icon(<><path d="M17 9H9.5A5 5 0 0 0 9.5 19H13.5" {...line} /><path d="M15.5 4.5V13.5L20.2 9Z" {...solid} /></>);
export const Download = icon(<><path d="M12 3.5V11" {...line} strokeWidth="2.8" /><path d="M7.5 10H16.5L12 15Z" {...solid} /><path d="M4.5 20H19.5" {...line} strokeWidth="2.8" /></>);

export const NewPage = icon(<><path d="M7.4 3H13.5L19 8.5V18.6A2.4 2.4 0 0 1 16.6 21H7.4A2.4 2.4 0 0 1 5 18.6V5.4A2.4 2.4 0 0 1 7.4 3Z" {...faded} /><path d="M12 10.5V17.5M8.5 14H15.5" {...line} /></>);

export const PanelLeft = icon(<><rect x="3" y="4" width="6.5" height="16" rx="2.2" /><rect x="11.3" y="4" width="9.7" height="16" rx="2.2" {...faded} /></>);
export const Layers = icon(<><path d="M12 4L20 8.5L12 13L4 8.5Z" {...solid} /><path d="M4 14.5L12 19L20 14.5" {...line} {...faded} /></>);
export const Scan = icon(<path d="M4.5 9V6.5A2 2 0 0 1 6.5 4.5H9M15 4.5H17.5A2 2 0 0 1 19.5 6.5V9M19.5 15V17.5A2 2 0 0 1 17.5 19.5H15M9 19.5H6.5A2 2 0 0 1 4.5 17.5V15" {...line} strokeWidth="2.7" />);
export const Expand = icon(<><path d="M14.5 9.5L18 6M9.5 14.5L6 18" {...line} /><path d="M14 4.5H19.5V10ZM10 19.5H4.5V14Z" {...solid} /></>);
export const Shrink = icon(<><path d="M16 8L20 4M8 16L4 20" {...line} /><path d="M13.5 5V10.5H19ZM10.5 19V13.5H5Z" {...solid} /></>);
export const MousePointer2 = icon(<path d="M5 4.5L19 10.2L12.8 12.8L10.2 19Z" {...solid} strokeWidth="2.6" />);
export const Move = icon(<><path d="M12 7V17M7 12H17" {...line} /><path d="M9.7 5.5L12 3L14.3 5.5ZM9.7 18.5L12 21L14.3 18.5ZM5.5 9.7L3 12L5.5 14.3ZM18.5 9.7L21 12L18.5 14.3Z" {...solid} strokeWidth="1.6" /></>);
export const Hand = icon(<><path d="M8 11.5V6.5M11.5 11V4.5M15 11.5V5.5M18.5 12.5V8.5" {...line} strokeWidth="2.7" /><path d="M6.7 11.2H19.9V14.5A7 7 0 0 1 12.9 21.3C9.8 21.3 8.3 20 6.9 17.8L4 13.3A1.5 1.5 0 0 1 6.5 11.7Z" /></>);
export const Trash2 = icon(<><path d="M4.5 6H19.5M9.5 3.4H14.5" {...line} strokeWidth="2.6" /><path d="M6 9.3H18L17.2 19A2.5 2.5 0 0 1 14.7 21.3H9.3A2.5 2.5 0 0 1 6.8 19Z" /></>);
export const Pencil = icon(<path d="M4.5 19.5L5.5 15L15.6 4.9A2.4 2.4 0 0 1 19.1 8.4L9 18.5ZM13.4 7.1L16.9 10.6" {...line} strokeWidth="2" />);
export const Crosshair = icon(<><circle cx="12" cy="12" r="6.5" {...line} /><path d="M12 2.8V5.5M12 18.5V21.2M2.8 12H5.5M18.5 12H21.2" {...line} />{ball(12, 12, 2.4)}</>);
export const Search = icon(<><circle cx="10.5" cy="10.5" r="6" {...line} strokeWidth="2.7" /><path d="M15.5 15.5L20 20" {...line} strokeWidth="3" /></>);
export const Lock = icon(<><path d="M8 10V8A4 4 0 0 1 16 8V10" {...line} /><rect x="4.5" y="10.8" width="15" height="10.2" rx="2.6" /></>);
export const Timer = icon(<><circle cx="12" cy="13.5" r="7.8" {...faded} /><path d="M10 2.8H14M12 13.5V9.5" {...line} />{ball(12, 13.5, 2)}</>);
export const FlaskConical = icon(<><path d="M8.5 3.7H15.5" {...line} /><path d="M10 6V10.5L4.6 18.3A1.9 1.9 0 0 0 6.2 21.2H17.8A1.9 1.9 0 0 0 19.4 18.3L14 10.5V6Z" /></>);
