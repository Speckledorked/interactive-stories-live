/** The MythOS compass star. Decorative: always sits beside the wordmark. */
export function CompassMark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" fill="none" aria-hidden className={className}>
      <circle cx="32" cy="32" r="17" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="32" cy="32" r="21" stroke="currentColor" strokeWidth="0.75" opacity="0.6" />
      {/* Each long point is two facets, one lit and one in shadow. */}
      {[0, 90, 180, 270].map((turn) => (
        <g key={turn} transform={`rotate(${turn} 32 32)`}>
          <path d="M32 1 L32 32 L27 27 Z" fill="currentColor" />
          <path d="M32 1 L32 32 L37 27 Z" fill="currentColor" opacity="0.45" />
        </g>
      ))}
      {[45, 135, 225, 315].map((turn) => (
        <path
          key={turn}
          transform={`rotate(${turn} 32 32)`}
          d="M32 13 L35 29 L32 32 L29 29 Z"
          fill="currentColor"
          opacity="0.75"
        />
      ))}
    </svg>
  )
}
