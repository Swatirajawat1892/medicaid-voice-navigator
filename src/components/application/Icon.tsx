const PATHS = {
  mic: "M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21",
  micOff: "M9 9v2a3 3 0 0 0 4.5 2.6M15 10.5V6a3 3 0 0 0-5.7-1.3M5.5 11a6.5 6.5 0 0 0 10 5.5M18.5 11a6.4 6.4 0 0 1-.5 2.5M12 17.5V21M4 4l16 16",
  pause: "M9 5.5v13M15 5.5v13",
  play: "M8 5.5v13l10.5-6.5L8 5.5Z",
  stop: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM9.3 9.3h5.4v5.4H9.3V9.3Z",
  keyboard: "M4 6.5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1ZM7 10h.01M10.5 10h.01M14 10h.01M17 10h.01M8 14h8",
  hand: "M8 12V6.2a1.4 1.4 0 0 1 2.8 0V11M10.8 10.500V4.700a1.400 1.400 0 0 1 2.800 0V11M13.600 10.600V6.200a1.400 1.400 0 0 1 2.800 0v7.300c0 4-2 6.800-5.200 6.800-2.600 0-3.900-1.300-5-3.600l-1.700-3.500c-.7-1.500 1.200-2.500 2.100-1.200L8 13.800",
  end: "M6 6l12 12M18 6 6 18",
  expand: "M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7",
  collapse: "M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6",
  check: "m5 12.500 4.500 4.500L19 7.500",
  chevron: "m7 10 5 5 5-5",
  pencil: "m4.500 19.500 1-4L16 5a2 2 0 0 1 3 3L8.500 18.500l-4 1Z",
  clock: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM12 8v4.300l2.800 1.700",
  question: "M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17ZM9.800 9.700a2.300 2.300 0 1 1 3.300 2.100c-.7.400-1.100.8-1.100 1.700M12 16.300h.01",
  wave: "M4 10.500v3M8 7.500v9M12 5v14M16 8.500v7M20 10.500v3",
  moon: "M19.500 14A8 8 0 0 1 10 4.500 8 8 0 1 0 19.500 14Z",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 3v1.500M12 19.500V21M3 12h1.500M19.500 12H21M5.600 5.600l1.100 1.100M17.300 17.300l1.100 1.100M5.600 18.400l1.100-1.100M17.300 6.700l1.100-1.100",
  dash: "M7 12h10",
  form: "M6.500 4h11a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM9 8.500h6M9 12h6M9 15.500h3.500",
} as const;
export type IconName = keyof typeof PATHS;

/** Decoration next to a text. Never the only way to tell something. */
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The product's mark: the sphere's orbits. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <ellipse cx="12" cy="12" rx="10" ry="4.200" transform="rotate(30 12 12)" />
      <ellipse cx="12" cy="12" rx="10" ry="4.200" transform="rotate(90 12 12)" />
      <ellipse cx="12" cy="12" rx="10" ry="4.200" transform="rotate(150 12 12)" />
    </svg>
  );
}
