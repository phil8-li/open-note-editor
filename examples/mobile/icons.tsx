/** SF Symbols-weight line icons for the mobile chrome (inline SVG, no network, currentColor). */
import type { ReactNode, SVGProps } from "react"

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

function icon(paths: ReactNode, stroke = 1.9) {
  return function Icon({ size = 22, ...rest }: IconProps) {
    return <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>{paths}</svg>
  }
}

export const ChevronLeft = icon(<path d="M15 5.5 8.5 12l6.5 6.5" />, 2.2)
export const ChevronDown = icon(<path d="m6 9.5 6 6 6-6" />, 2.2)
export const Ellipsis = icon(<><circle cx="5.5" cy="12" r="1.5" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" /><circle cx="18.5" cy="12" r="1.5" fill="currentColor" stroke="none" /></>)
export const NotesList = icon(<><rect x="4" y="3.5" width="16" height="17" rx="3.5" /><path d="M8 8.5h8M8 12h8M8 15.5h5" /></>)
export const Plus = icon(<path d="M12 5v14M5 12h14" />, 2.3)
export const Sparkles = icon(<><path d="M10 3.5 11.6 8a3 3 0 0 0 1.9 1.9L18 11.5l-4.5 1.6a3 3 0 0 0-1.9 1.9L10 19.5 8.4 15a3 3 0 0 0-1.9-1.9L2 11.5l4.5-1.6A3 3 0 0 0 8.4 8Z" /><path d="M18.5 3v4M16.5 5h4" /></>, 1.7)
export const Mic = icon(<><rect x="8.5" y="3" width="7" height="12" rx="3.5" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></>)
export const Waveform = icon(<path d="M4 10v4M8 6.5v11M12 4v16M16 7.5v9M20 10.5v3" />, 2)
export const Stop = icon(<rect x="6.5" y="6.5" width="11" height="11" rx="2.5" fill="currentColor" stroke="none" />)
export const Bold = icon(<path d="M7.5 4.5h5.2a3.6 3.6 0 0 1 0 7.2H7.5Zm0 7.2h6.1a3.9 3.9 0 0 1 0 7.8H7.5Z" />, 2.3)
export const Italic = icon(<path d="M10.5 4.5h7M6.5 19.5h7M14 4.5l-4 15" />, 2)
export const HeadingTwo = icon(<><path d="M3.5 6v12M11.5 6v12M3.5 12h8" /><path d="M14.5 9.6a2.6 2.6 0 0 1 5 1c0 2.4-5 4-5 7.4h5.2" /></>, 1.9)
export const BulletList = icon(<><circle cx="5" cy="7" r="1.3" fill="currentColor" stroke="none" /><circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="5" cy="17" r="1.3" fill="currentColor" stroke="none" /><path d="M9.5 7H20M9.5 12H20M9.5 17H20" /></>)
export const NumberedList = icon(<><path d="M4 5.5h1.5v4M4 9.5h3M4 14.5a1.6 1.6 0 0 1 3 .6c0 1.2-3 1.9-3 3.4h3" /><path d="M10.5 7H20M10.5 12H20M10.5 17H20" /></>, 1.7)
export const Checklist = icon(<><rect x="3.5" y="4" width="6" height="6" rx="1.6" /><path d="m4.9 16.4 1.6 1.6 3-3.2M13 7h7.5M13 17h7.5" /></>, 1.8)
export const Quote = icon(<path d="M9.5 7.5c-3 .5-4.5 2.6-4.5 5.6v3.4h4.5v-4.5H6.8M19 7.5c-3 .5-4.5 2.6-4.5 5.6v3.4H19v-4.5h-2.7" />, 1.8)
export const Link = icon(<><path d="M10 14a4.2 4.2 0 0 0 6 0l3-3a4.2 4.2 0 0 0-6-6l-1 1" /><path d="M14 10a4.2 4.2 0 0 0-6 0l-3 3a4.2 4.2 0 0 0 6 6l1-1" /></>)
export const Code = icon(<path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5" />)
export const Table = icon(<><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="M3.5 10h17M3.5 14.5h17M9.5 10v9M15 10v9" /></>, 1.7)
export const Text = icon(<path d="M5 6.5V5h14v1.5M12 5v14M9 19h6" />)
export const HeadingOne = icon(<><path d="M3.5 6v12M11.5 6v12M3.5 12h8" /><path d="M15.5 9l2.5-2v11" /></>, 1.9)
export const HeadingThree = icon(<><path d="M3.5 6v12M11.5 6v12M3.5 12h8" /><path d="M14.8 8.2a2.5 2.5 0 0 1 4.4 1.5 2.3 2.3 0 0 1-2.3 2.3 2.4 2.4 0 1 1-2.2 3.5" /></>, 1.8)
export const Check = icon(<path d="m5 12.5 4.5 4.5L19 7.5" />, 2.4)
export const Close = icon(<path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />, 2.2)
export const Sun = icon(<><circle cx="12" cy="12" r="4" /><path d="M12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M5.5 18.5l1.4-1.4M17.1 6.9l1.4-1.4" /></>)
export const Moon = icon(<path d="M19.5 14.6A8 8 0 0 1 9.4 4.5a8 8 0 1 0 10.1 10.1Z" />)
export const Search = icon(<><circle cx="10.8" cy="10.8" r="6.3" /><path d="m15.5 15.5 4.5 4.5" /></>, 2)
export const Expand = icon(<path d="M14.5 4.5h5v5M9.5 19.5h-5v-5M19.5 4.5l-6 6M4.5 19.5l6-6" />)
export const Collapse = icon(<path d="M19.5 9.5h-5v-5M4.5 14.5h5v5M14.5 9.5l6-6M9.5 14.5l-6 6" />)
export const Outline = icon(<path d="M4 6h16M8 11h12M8 16h12M4 11h.01M4 16h.01" />)
export const Play = icon(<path d="M7.5 5.5v13l11-6.5Z" fill="currentColor" />, 1.4)
export const Reset = icon(<><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9" /><path d="M4.5 4.5V9H9" /></>)
export const Trash = icon(<path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.9 12.2h9.2L17.5 7M10.2 11v5M13.8 11v5" />, 1.8)
export const Duplicate = icon(<><rect x="8.5" y="8.5" width="11" height="11" rx="2.5" /><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" /></>, 1.8)
export const ArrowUp = icon(<path d="M12 19V5.5M6 11.5l6-6 6 6" />, 2)
export const ArrowDown = icon(<path d="M12 5v13.5M6 12.5l6 6 6-6" />, 2)
export const Swap = icon(<path d="M7 4.5 3.5 8 7 11.5M3.5 8h13M17 12.5l3.5 3.5-3.5 3.5M20.5 16h-13" />, 1.8)
export const Upload = icon(<><path d="M12 15.5V4.5M7.5 9 12 4.5 16.5 9" /><path d="M4.5 14.5v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3" /></>, 1.8)
export const Gear = icon(<><circle cx="12" cy="12" r="3" /><path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.6-2-3.4-2.4.9a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.4A7.5 7.5 0 0 0 7 6.4l-2.4-.9-2 3.4 2 1.6a7.6 7.6 0 0 0 0 3l-2 1.6 2 3.4 2.4-.9a7.5 7.5 0 0 0 2.6 1.5l.4 2.4h4l.4-2.4a7.5 7.5 0 0 0 2.6-1.5l2.4.9 2-3.4Z" /></>, 1.6)
