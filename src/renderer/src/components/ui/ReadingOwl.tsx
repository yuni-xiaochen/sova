import { useId } from 'react'

/** Decorative bookplate for the empty reading canvas. */
export function ReadingOwl() {
  const id = useId()
  return (
    <svg className="reading-owl" viewBox="0 0 260 164" aria-hidden="true" fill="none">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="var(--art-feather)" />
          <stop offset="1" stopColor="var(--art-ink)" />
        </linearGradient>
        <linearGradient id={id + '-pages'}>
          <stop stopColor="var(--art-paper)" />
          <stop offset=".7" stopColor="var(--art-sky)" />
          <stop offset="1" stopColor="var(--art-shade)" />
        </linearGradient>
        <g id={id + '-leaf'} strokeLinejoin="round" strokeLinecap="round">
          <path d="M130 117Q107 97 57 98L72 138Q104 136 130 148Z"
            fill="var(--art-ink)" stroke="var(--art-ink)" strokeWidth="4" />
          <path d="M130 115Q101 99 59 95L73 135Q110 134 130 145Z"
            fill="var(--art-shade)" stroke="var(--art-glint)" />
          <path d="M130 113Q110 93 63 91L76 131Q105 130 130 145Z"
            fill="var(--art-sky)" stroke="var(--art-glint)" />
          <path d="M130 110Q110 89 68 86L79 126Q109 129 130 144Z"
            fill={`url(#${id}-pages)`} stroke="var(--art-glint)" />
          <path d="M84 99Q104 102 118 111M86 106Q106 110 119 118M88 113L103 118"
            stroke="var(--art-glint)" strokeWidth="1.5" opacity=".75" />
        </g>
      </defs>
      <ellipse cx="130" cy="149" rx="94" ry="5" fill="var(--accent-soft)" />
      <g stroke="var(--art-glint)" strokeLinecap="round" strokeWidth="1.6">
        <path d="M37 122C5 108 12 83 41 89M203 53C243 45 256 80 222 95"
          strokeDasharray="2 5" opacity=".7" />
        <path d="m66 51-8-8m4 19-12-3m124-31 4-9m6 17 10-7" />
      </g>
      <g fill="var(--art-glint)">
        <path d="M51 68q1 9 9 10-8 1-9 10-1-9-9-10 8-1 9-10M214 55q2 13 12 14-10 2-12 14-2-12-12-14 10-1 12-14M121 3q1 7 7 8-6 1-7 8-1-7-7-8 6-1 7-8" />
        <circle cx="35" cy="47" r="2" /><circle cx="228" cy="110" r="2.5" />
        <circle cx="200" cy="43" r="2" /><circle cx="65" cy="19" r="2.5" />
      </g>
      <g transform="rotate(-6 130 80)">
        <path d="M86 59Q81 46 83 23Q100 34 106 33Q130 24 154 33Q164 32 177 23Q179 44 174 59C193 109 170 131 130 131S67 109 86 59"
          fill={`url(#${id})`} />
        <path d="M91 45Q111 33 130 49Q149 33 169 45Q142 42 130 62Q117 42 91 45"
          fill="var(--art-glint)" />
        {[111, 149].map((cx) => (
          <g key={cx}>
            <circle cx={cx} cy="68" r="21" fill="var(--art-paper)" />
            <circle cx={cx + (cx < 130 ? 4 : -4)} cy="72" r="10" fill="var(--art-ink)" />
            <circle cx={cx + (cx < 130 ? 7 : -1)} cy="69" r="3" fill="var(--art-paper)" />
          </g>
        ))}
        <path d="M124 86Q130 80 136 86L130 93Z" fill="var(--art-shade)" />
      </g>
      <use href={'#' + id + '-leaf'} />
      <use href={'#' + id + '-leaf'} transform="translate(260 0) scale(-1 1)" />
      <path d="M166 129l10-2-5 24-5-6-6 4Z" fill="var(--art-feather)" />
      <path d="M79 80C55 84 49 117 61 118Q72 120 79 101L72 100ZM181 80C205 84 211 117 199 118Q188 120 181 101L188 100Z"
        fill="var(--art-ink)" />
    </svg>
  )
}
