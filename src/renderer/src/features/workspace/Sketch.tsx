import { memo } from 'react'

const paper = 'var(--bg-app)'
const wash = 'var(--sketch-fill)'
const ink = 'currentColor'

// Small pen drawings for empty pages. These don't replace the action icons.
const plates = {
  camera: (
    <g transform="rotate(-8 32 27)">
      <path d="M15 16V13Q15 12 16 12H20Q21 12 21 13V16M26 16L29 11H40L43 16" fill={wash} />
      <rect x="10" y="16" width="43" height="27" rx="4" fill={paper} />
      <path d="M10 23H53V36H10Z" fill={wash} />
      <rect x="14" y="18.5" width="6" height="2" rx=".5" fill={ink} stroke="none" />
      <circle cx="34" cy="29.5" r="10.5" fill={paper} />
      <circle cx="34" cy="29.5" r="7.2" fill={wash} />
      <path d="M30 29a4 4 0 0 1 4-4M50 10l2-4m2 7 5-2M5 30H2" />
    </g>
  ),
  compass: (
    <>
      <path d="M4 45Q4 38 12 39T20 35M46 12Q48 6 55 10" strokeDasharray="2 3" />
      <g transform="rotate(20 32 28)">
        <circle cx="32" cy="6" r="4" fill={paper} />
        <circle cx="32" cy="28" r="19" fill={wash} />
        <circle cx="32" cy="28" r="15.6" fill={paper} />
        <path d="M32 13V16M32 40V43M17 28H20M44 28H47" />
        <path d="M36 16L36 30 28 40 28 26Z" fill={wash} />
        <path d="M36 16L36 30 28 26Z" fill={ink} />
        <circle cx="32" cy="28" r="1.8" fill={paper} />
      </g>
    </>
  ),
  conversation: (
    <>
      <path d="M25 39c-6-3-8-10-4-16s12-8 19-6c10 1 17 8 15 16q-1 4-6 7l2 6-10-4Q31 43 25 39Z" fill={wash} />
      <path d="M14 32C1 22 11 8 26 8S48 20 41 29Q36 36 22 35L12 39Z" fill={paper} />
      <path d="M18 19H35M18 24H30M52 14l3-4m1 7 5-1" />
      <path d="M34 35h.5m4-1h.5m4-1h.5" strokeWidth="2.2" />
    </>
  ),
  sunrise: (
    <>
      <path d="M20 31a12 12 0 0 1 24 0" fill={wash} />
      <path d="M32 7V13M20 11l3 5M12 20l5 3M44 11l-3 5M52 20l-5 3" />
      <path d="M4 27Q14 21 32 34Q47 23 59 28M13 32Q30 28 44 36H8M49 34L59 34M19 41H46M29 45H38" />
    </>
  ),
  plane: (
    <>
      <path d="M4 42C24 52 28 37 19 38S20 51 35 40" strokeDasharray="2 3" />
      <path d="M7 21L56 6 43 42 30 31 23 37 21 26Z" fill={paper} />
      <path d="M21 26L56 6 25 28 23 37Z" fill={ink} />
      <path d="M25 28L56 6 43 42Z" fill={wash} />
      <path d="M6 30L13 28M10 34L17 32" />
    </>
  ),
  book: (
    <g transform="rotate(-8 32 26)">
      <path d="M13 38V14q0-5 5-5H49V38Z" fill={wash} />
      <path d="M49 35H18a4 4 0 0 0 0 8H49V41H47V36H49Z" fill={paper} />
      <path d="M18 39H43M20 9V35M26 17H42M26 21H37" />
      <path d="M35 35V47L39 43 43 47V35Z" fill={wash} />
    </g>
  ),
  folder: (
    <>
      <path d="M8 38V15q0-3 3-3H25l4 4h20q3 0 3 3v19Z" fill={wash} />
      <g transform="rotate(8 34 22)">
        <rect x="19" y="8" width="28" height="28" rx="2" fill="var(--bg-inspector)" />
        <path d="M25 14H39M25 18H35" />
      </g>
      <path d="M8 39L13 25Q14 23 17 23H56Q59 23 58 26L53 40Q52 42 49 42H11Q7 42 8 39Z" fill={wash} />
      <path d="M11 42H54M3 42H6M54 16l3-4m0 7 4-1" />
    </>
  ),
}

export const Sketch = memo(function Sketch({ kind }: { kind: keyof typeof plates }) {
  return (
    <svg className="sketch" aria-hidden="true" viewBox="0 0 64 52" fill="none" stroke={ink}
      strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
      {plates[kind]}
    </svg>
  )
})
