interface M31aLogoProps {
  size?: number;
  idPrefix?: string;
}

/**
 * Official M31A SVG emblem matching repository root M31A.svg.
 */
export function M31aLogo({ size = 24, idPrefix = 'm31a' }: M31aLogoProps) {
  const leftLegId = `${idPrefix}-left-leg`;
  const rightLegId = `${idPrefix}-right-leg`;
  const topFaceId = `${idPrefix}-top-face`;
  const leftFacetId = `${idPrefix}-left-facet`;
  const rightFacetId = `${idPrefix}-right-facet`;
  const glowId = `${idPrefix}-soft-glow`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      width={size}
      height={size}
      role="img"
      aria-label="M31A logo"
    >
      <defs>
        <linearGradient id={leftLegId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8ccf7e" />
          <stop offset="0.52" stopColor="#66b36b" />
          <stop offset="1" stopColor="#3f8756" />
        </linearGradient>
        <linearGradient id={rightLegId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#96d688" />
          <stop offset="0.48" stopColor="#69b66d" />
          <stop offset="1" stopColor="#418a58" />
        </linearGradient>
        <linearGradient id={topFaceId} x1="0" y1="0" x2="1" y2="0.8">
          <stop offset="0" stopColor="#98d88a" />
          <stop offset="0.48" stopColor="#b9eab0" />
          <stop offset="1" stopColor="#8ccf7e" />
        </linearGradient>
        <linearGradient id={leftFacetId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8ccf7e" stopOpacity="0.05" />
          <stop offset="1" stopColor="#3c8254" stopOpacity="0.42" />
        </linearGradient>
        <linearGradient id={rightFacetId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#c6f0bd" stopOpacity="0.15" />
          <stop offset="1" stopColor="#3f8758" stopOpacity="0.34" />
        </linearGradient>
        <filter id={glowId} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="5" result="blur" />
          <feColorMatrix
            in="blur"
            type="matrix"
            values="0.32 0 0 0 0.22  0 0.86 0 0 0.44  0 0 0.34 0 0.18  0 0 0 0.40 0"
            result="glow"
          />
          <feMerge>
            <feMergeNode in="glow" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      <g filter={`url(#${glowId})`}>
        <path
          d="M34 132 L151 225 V423 Q151 439 138 447 L49 395 Q34 386 34 369 Z"
          fill={`url(#${leftLegId})`}
        />
        <path
          d="M361 225 L478 132 V369 Q478 386 463 395 L374 447 Q361 439 361 423 Z"
          fill={`url(#${rightLegId})`}
        />
        <path
          d="M34 132 L151 225 V423 Q151 439 138 447 L49 395 Q34 386 34 369 Z"
          fill={`url(#${leftFacetId})`}
        />
        <path
          d="M361 225 L478 132 V369 Q478 386 463 395 L374 447 Q361 439 361 423 Z"
          fill={`url(#${rightFacetId})`}
        />
        <path
          d="M38 111 L111 47 Q121 38 132 47 L256 151 L380 47 Q391 38 402 47 L474 109 Q483 117 473 126 L268 291 Q256 301 244 291 L39 126 Q29 117 38 111 Z"
          fill={`url(#${topFaceId})`}
        />
        <path
          d="M38 111 L111 47 Q121 38 132 47 L256 151 L174 223 L39 126 Q29 117 38 111 Z"
          fill="#8ccf7e"
          opacity="0.18"
        />
        <path
          d="M256 151 L380 47 Q391 38 402 47 L474 109 Q483 117 473 126 L338 235 Z"
          fill="#c9f2bf"
          opacity="0.16"
        />
        <path
          d="M174 223 L256 151 L338 235 L268 291 Q256 301 244 291 Z"
          fill="#b2e5a7"
          opacity="0.20"
        />
      </g>
    </svg>
  );
}
