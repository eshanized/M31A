interface M31aLogoProps {
  size?: number;
  idPrefix?: string;
  /** 'dark' = artwork for dark backgrounds (white fills); 'light' = dark fills for light backgrounds. */
  variant?: 'dark' | 'light';
}

/**
 * Official M31A SVG emblem matching repository root M31A_icon.svg.
 */
export function M31aLogo({
  size = 24,
  idPrefix = 'm31a',
  variant = 'dark',
}: M31aLogoProps) {
  const lightningId = `${idPrefix}-lightning`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 280 280"
      width={size}
      height={size}
      role="img"
      aria-label="M31A logo"
    >
      <defs>
        <linearGradient
          id={lightningId}
          x1="257"
          y1="50"
          x2="139"
          y2="230"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FF493F" />
          <stop offset="100%" stopColor="#ED174C" />
        </linearGradient>
      </defs>

      <path
        d="M23 50 H77 L139 154 H173 L139 230 L71 122 V230 H23 Z"
        fill={variant === 'dark' ? '#FFFFFF' : '#15171C'}
      />
      <path
        d="M63 106 L139 210 L163 154 H173 L139 230 L71 122 V230 H63 Z"
        fill={variant === 'dark' ? '#E1E4EC' : '#9AA3B5'}
      />
      <path
        d="M201 50 H255 L187 136 H225 L139 230 L173 154 H139 Z"
        fill={`url(#${lightningId})`}
      />
      <path
        d="M257 64 V230 H209 V168 L249 124 H209 Z"
        fill={`url(#${lightningId})`}
      />
    </svg>
  );
}
