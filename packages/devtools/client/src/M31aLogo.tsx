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
  const paint = isSmall ? solid : `url(#${idPrefix}-signal-${variant})`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="-10 121 470 294"
      width={size}
      height={size}
      fill="none"
      role="img"
      aria-label="M31A logo"
    >
      <defs>
        <linearGradient
          id={`${idPrefix}-signal-dark`}
          x1="30"
          y1="161"
          x2="421"
          y2="375"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#FF6458" />
          <stop offset="0.55" stopColor="#ED174C" />
          <stop offset="1" stopColor="#A20F38" />
        </linearGradient>
        <linearGradient
          id={`${idPrefix}-signal-light`}
          x1="30"
          y1="161"
          x2="421"
          y2="375"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#ED174C" />
          <stop offset="0.55" stopColor="#C4103C" />
          <stop offset="1" stopColor="#8E0E2E" />
        </linearGradient>
      </defs>
      <g
        fill="none"
        stroke={paint}
        strokeMiterlimit="10"
        strokeWidth={isSmall ? 12 : 6}
      >
        <path d="m155.53 199.8c0 4.15-0.75 8.4-2.31 12.53l-32.77 85.99-19.42 50.96c-6.96 18.21-27.31 27.33-45.52 20.4-18.21-6.93-27.33-27.31-20.4-45.52l52.21-136.94c5.37-14.06 18.75-22.69 32.96-22.69h0.33c4.06 0.05 8.19 0.79 12.21 2.31 14.07 5.37 22.71 18.74 22.71 32.96z" />
        <path d="m185.36 369.68c-3.97 1.49-8.05 2.24-12.04 2.29-14.38 0.23-28.04-8.45-33.45-22.69l-19.42-50.96 32.77-85.99c1.56-4.13 2.31-8.38 2.31-12.53 0-14.22-8.64-27.59-22.71-32.96-4.02-1.52-8.15-2.26-12.21-2.31 14.22 0 27.59 8.63 32.96 22.69l19.75 51.82 32.44 85.12c6.93 18.21-2.19 38.59-20.4 45.52z" />
        <path d="m155.53 199.8c0 4.15-0.75 8.4-2.31 12.53l-32.77 85.99-32.8-85.99c-1.56-4.13-2.31-8.38-2.31-12.53 0-14.22 8.64-27.59 22.71-32.96 4.02-1.52 8.15-2.26 12.23-2.31h0.33c4.06 0.05 8.19 0.79 12.21 2.31 14.07 5.37 22.71 18.74 22.71 32.96z" />
        <path d="m261.29 199.77c0 4.18-0.74 8.43-2.33 12.56l-32.77 85.99-19.42 50.96c-5.42 14.24-19.07 22.92-33.45 22.69 3.99-0.05 8.07-0.8 12.04-2.29 18.21-6.93 27.33-27.31 20.4-45.52l-32.44-85.12 19.74-51.82c5.37-14.06 18.75-22.69 32.96-22.69h0.33c4.08 0.05 8.22 0.79 12.23 2.31 14.05 5.34 22.71 18.74 22.71 32.93z" />
        <path d="m291.12 369.68c18.2-6.94 27.33-27.31 20.39-45.51l-52.2-136.95c-6.93-18.19-27.31-27.32-45.51-20.39-18.19 6.94-27.32 27.32-20.39 45.51l52.2 136.95c6.94 18.19 27.31 27.32 45.51 20.39z" />
      </g>
      <path
        aria-label="31"
        fill={paint}
        d="m362 191h-9.6c-0.2 0-0.3 0-0.4-0.3-0.1-0.3 0-0.4 0.2-0.5 6-3.7 8.8-10.7 7-17.5-1.8-7.1-8.6-11.9-16-11.9h-18.3c-4.5 0-8.1 3.8-7.7 8.4 0.3 4 4 7 8.1 7h18.5c0.3 0 0.4 0 0.5 0.3 0 0.4 0 0.4-0.2 0.5-6 3.7-8.8 10.7-7.1 17.5 1.9 7.2 8.6 12 16.1 12 5.2 0 9.4 4.2 9.4 9.4v9.6c0 6-4.8 10.9-10.8 10.9h-38.5c-4.5 0-8.1 3.8-7.7 8.4 0.4 4.1 4.1 7 8.1 7h48.4c8.8 0 16-7.1 16-15.9v-28.9c0-8.8-7.2-16-16-16zm35.5-29.1c-4 0.4-7 4.1-7 8.1v74.9c0 4 3 7.7 7 8.1 4.6 0.4 8.5-3.2 8.5-7.7v-75.7c0-4.5-3.9-8.1-8.5-7.7z"
      />
      <path
        aria-label="A"
        fill={paint}
        d="m338 368.2l37.2-16.1c10.2-4.4 22.1 0.5 26.2 10.8 1.4 3.7 5 6.2 9 6.2h0.4c7 0 11.7-7.2 8.9-13.6l-39.2-90.2c-1.6-3.5-5-5.8-8.9-5.8h-4.1c-3.9 0-7.4 2.3-8.9 5.9l-38.9 90.1c-2.7 6.4 2 13.6 8.9 13.6h5.6c1.3 0 2.6-0.3 3.8-0.9zm40.7-37.2l-11.2 4.9c-7.8 3.4-15.9-4.3-12.9-12.4l6.5-17c3.1-8.4 14.9-8.4 18.1-0.1l4.7 12.2c1.9 4.9-0.4 10.3-5.2 12.4z"
      />
    </svg>
  );
}
