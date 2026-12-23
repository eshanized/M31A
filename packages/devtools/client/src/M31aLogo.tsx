interface M31aLogoProps {
  size?: number;
  idPrefix?: string;
  /** 'dark' = artwork for dark backgrounds; 'light' = artwork for light backgrounds. */
  variant?: 'dark' | 'light';
}

/**
 * Official M31A emblem matching assets/M31A_icon.svg.
 * User-provided mark with the M31A brand gradient. Below 32px it switches
 * to the small-size treatment: solid crimson with stroke-fattened detail.
 */
export function M31aLogo({
  size = 24,
  idPrefix = 'm31a',
  variant = 'dark',
}: M31aLogoProps) {
  const isSmall = size < 32;
  const solid = variant === 'dark' ? '#ED174C' : '#C4103C';

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="32 40 82 88"
      width={size}
      height={size}
      fill="none"
      role="img"
      aria-label="M31A logo"
    >
      <defs>
        <linearGradient
          id={`${idPrefix}-signal-dark`}
          x1="39"
          y1="48"
          x2="107"
          y2="121"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#FF6458" />
          <stop offset="0.55" stopColor="#ED174C" />
          <stop offset="1" stopColor="#A20F38" />
        </linearGradient>
        <linearGradient
          id={`${idPrefix}-signal-light`}
          x1="39"
          y1="48"
          x2="107"
          y2="121"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#ED174C" />
          <stop offset="0.55" stopColor="#C4103C" />
          <stop offset="1" stopColor="#8E0E2E" />
        </linearGradient>
      </defs>
      <path
        d="m97 75.38c0-7.27.26-15.65.73-20.29a8 8 0 0 0 1-1.82c.54-1.69-.32-2.82-.53-2.49s-.44 1.7-2 1.55-4.58-1.59-7-2.38a4.9 4.9 0 0 0 -4.92 1.34 42.58 42.58 0 0 0 -4 7.06 3.05 3.05 0 0 0 -.13.4 30.42 30.42 0 0 0 -1.5 3.8c0-2.85.07-5.37.09-6.93a26.47 26.47 0 0 0 2.07-3.15c.73-1.33-.13-2.72-.44-2.41a2.19 2.19 0 0 1 -2.13 1.48 34.5 34.5 0 0 1 -7.45-2.54 4.4 4.4 0 0 0 -5 1.59 36 36 0 0 0 -3.16 6.41 4 4 0 0 0 -.12.5c-.35.83-.81 2-1.24 3.2 0-1.68 0-3.14.07-4.19a1.43 1.43 0 0 0 .33-.59c.17-1.32-1.33-4.45-3.56-6s-5.57-1.85-6.24-1.2c-1.16 1.11-7.11 6.81-7.69 7.45a1.74 1.74 0 0 0 .62 2.58c.73.2-.21-1.65 1.19-2.21s3.57.48 4.72 1.68a7.51 7.51 0 0 1 1.71 3.78c-.06 3.84-.13 8.92-.13 13.15-6.52 0-11.55.08-12.39.17-.58.06 1 1.7 2 1.91a2.81 2.81 0 0 0 3.17 2c1 0 3.68-.22 7.24-.46v2.31c.09 2.49.19 5.52.46 8.27a42.51 42.51 0 0 1 0 4.55 11.49 11.49 0 0 1 -1.47 4.67.21.21 0 0 0 .27.29 10 10 0 0 0 3-2.3c1.58 4 3.87 7.27 4.59 6.72a56.2 56.2 0 0 0 7.47-7.84c.44-.62-.53-.35-2.29-2.73a13.82 13.82 0 0 1 -1.73-3.13 45.64 45.64 0 0 1 -1.41-9.7c0-.43 0-1 0-1.67 2.71-.16 5.58-.31 8.48-.43v2.58c.13 3.36.33 7.47.8 10.83.63 6.59 4.7 12.62 5.89 12s7.49-7 8-8.72c.17-.62-1.15-.09-2.56-1.94-.48-.63-1.48-1.87-2.49-6.48a47.34 47.34 0 0 1 -.74-6.89c0-.44 0-1 0-1.68 3.22-.09 6.66-.17 9.84-.24.16 5.94.53 14.33 1 20.25.51 6.81 1.22 13.42.69 16.54-.66 3.87-4.36 5.1-5.27 5.35-.47.14 1.09 1.48 2.84.37a24.36 24.36 0 0 0 8.9-11.54 27.89 27.89 0 0 0 1.25-9.47c-.26-5.39-.83-16.74-.83-21.69 1.32 0 2.29-.09 2.79-.15 1.51-.15 7.12-1 5.73-1.23-.52-.1-3.91-.21-8.52-.29zm-35.84-.23c0-1.65 0-3.53 0-5.47a42.36 42.36 0 0 1 1.06-6.06c.71-2.59 1.81-5.3 3-5.47a2.88 2.88 0 0 1 1.17.1 22.19 22.19 0 0 1 3.4 1.75c-.07 4.12-.16 10.33-.16 15.19zm17.38 0c0-1.41 0-3 0-4.72a35.89 35.89 0 0 1 1-4.8c1-3 1.74-5 3.3-6.13a2 2 0 0 1 1.86-.1 27.42 27.42 0 0 1 3.91 2.12c-.16 3-.29 6.8-.29 10.88v2.84c-3.24-.03-6.61-.06-9.8-.08z"
        fill={isSmall ? solid : `url(#${idPrefix}-signal-${variant})`}
        stroke={isSmall ? solid : 'none'}
        strokeWidth={isSmall ? 6 : 0}
        strokeLinejoin="round"
      />
    </svg>
  );
}
