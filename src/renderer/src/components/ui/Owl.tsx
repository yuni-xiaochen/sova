import { useId } from 'react'

export function Owl({ avatar = false }: { avatar?: boolean }) {
  const plumage = useId()
  return (
    <svg className="owl" viewBox={avatar ? '2 0 60 60' : '0 0 64 64'} aria-hidden="true">
      <defs>
        <linearGradient id={plumage} x1=".25" y1="0" x2=".5" y2=".9">
          <stop stopColor="var(--owl-crown)" />
          <stop offset="1" stopColor="var(--owl-wing)" />
        </linearGradient>
      </defs>
      <g transform="rotate(-5 32 29)">
        <path
          fill={`url(#${plumage})`}
          d="M6 23Q3 14 5 4Q5 2 7 3Q14 8 19 8Q32 4 45 8Q50 8 57 3Q59 2 59 4Q61 14 58 23C65 43 52 56 32 56S-1 43 6 23Z"
        />
        <path
          fill="var(--art-sky)"
          d="M10 14Q20 7 32 14Q44 7 54 14Q40 11 32 22Q24 11 10 14"
          opacity=".58"
        />
        {[21, 43].map((x) => {
          const pupil = x < 32 ? 23 : 41
          return (
            <g key={x}>
              <circle cx={x} cy="26.5" r="12" fill="var(--art-paper)" />
              <circle cx={pupil} cy="28.5" r="6.5" fill="var(--art-ink)" />
              <circle cx={pupil + 2} cy="26" r="2.2" fill="var(--art-paper)" />
            </g>
          )
        })}
        <path fill="var(--art-sky)" d="M28 38Q32 34.5 36 38L32 43Z" />
      </g>
      {!avatar && (
        <g>
          <path
            fill="var(--owl-wing)"
            d="M3 42Q19 42 32 48Q45 42 61 42L56 57Q43 57 32 63Q21 57 8 57Z"
          />
          <path
            fill="var(--art-shade)"
            d="M6 42Q20 42 32 48Q44 42 58 42L54 54Q41 54 32 60Q23 54 10 54Z"
          />
          <path fill="var(--art-paper)" d="M9 40Q20 40 31 47L32 58Q24 52 12 51Z" />
          <path fill="var(--art-sky)" d="M55 40Q44 40 33 47L32 58Q40 52 52 51Z" />
          <path
            fill="var(--owl-wing)"
            d="M6 34Q0 39 2 47C4 54 12 47 13 43Q8 41 6 34M58 34Q64 39 62 47C60 54 52 47 51 43Q56 41 58 34"
          />
        </g>
      )}
    </svg>
  )
}
