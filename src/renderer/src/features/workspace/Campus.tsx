import { memo, useId } from 'react'

// A printed campus skyline. One set of paths serves both the cover and the field notes.
export const Campus = memo(function Campus() {
  const id = useId()
  const ref = (name: string) => '#' + id + name
  const ink = 'currentColor'
  const paper = 'var(--bg-app)'
  const wash = 'var(--campus-wash)'
  return (
    <svg aria-hidden="true" className="campus" viewBox="0 0 520 214" fill="none"
      stroke={ink} strokeLinecap="round" strokeLinejoin="round">
      <defs>
        <linearGradient id={id + 'fade'}>
          <stop stopColor={ink} stopOpacity="0" />
          <stop offset=".38" stopColor={ink} />
          <stop offset=".91" stopColor={ink} />
          <stop offset="1" stopColor={ink} stopOpacity="0" />
        </linearGradient>
        <mask id={id + 'edges'} style={{ maskType: 'alpha' }}>
          <rect width="520" height="214" fill={'url(' + ref('fade') + ')'} stroke="none" />
        </mask>
        <path id={id + 'fir'} fill={ink} strokeWidth=".6"
          d="M0 0L-2 -31 -13 -29 -7 -35 -11 -35 -5 -42 -9 -41 -4 -48 -7 -47 -3 -55 -5 -54 0 -69 5 -55 3 -56 7 -47 4 -48 9 -42 6 -42 11 -35 7 -36 14 -29 2 -31Z" />
        <g id={id + 'tree'} strokeWidth=".9">
          <path fill={wash} d="M0 -12Q-7 -9 -10 -14Q-20 -12 -18 -21Q-23 -25 -16 -30Q-19 -40 -11 -41Q-10 -48 -5 -47Q0 -57 7 -48Q15 -50 14 -39Q22 -35 17 -29Q24 -25 18 -19Q22 -12 12 -14Q6 -8 0 -12Z" />
          <path d="M0 0L-1 -40M-1 -18L-12 -27M0 -25L8 -38M0 -15L13 -25M-2 -27L-9 -37M5 -20L6 -26" />
        </g>
        {/* 林堂南立面。三层拱廊的中间一间较宽，二层是浅拱。 */}
        <g id={id + 'bay'} fill={wash}>
          <path d="M-7 102V89a7 7 0 0 1 14 0v13ZM-7 132V112Q0 107 7 112V132ZM-7 160V144a7 7 0 0 1 14 0v16Z" />
          <path d="M-4 101V89H4V101M-4 131V115H4V131M-4 160V145H4V160" fill={paper} strokeWidth=".8" />
          <path d="M-4 93H4M-4 119H4M-4 149H4M0 93V101M0 119V131M0 149V160" strokeWidth=".7" />
          <path d="M-8 89H-6M6 89H8M-8 144H-6M6 144H8" strokeWidth="1.6" />
        </g>
        <g id={id + 'window'} fill={wash}>
          <path d="M-4.5 0V-15H4.5V0Z" />
          <path d="M-4 -10H4M0 -10V0" strokeWidth=".75" />
          <path d="M-5.5 0H5.5M-5 -16H5" />
        </g>
        <g id={id + 'clock'} fill={paper}>
          <path d="M0 29V7" />
          <path d="M0 9C-4 7 -6 12 -11 10V16C-6 18 -4 13 0 15Z" fill={ink} />
          <path d="M-14 67V32H-12V29H12V32H14V67Z" />
          <path d="M-14 34H14M-14 56H14M-11 34V56M11 34V56M-9 31.5H-7M7 31.5H9M-2 31.5H2" />
          <path d="M-8 66V61a2 2 0 0 1 4 0v5M-2 66V61a2 2 0 0 1 4 0v5M4 66V61a2 2 0 0 1 4 0v5" fill={ink} />
          <circle cy="45" r="9" fill={wash} />
          <circle cy="45" r="7.4" />
          <path d="M-3.6 42.5L0 45 4.5 40.8" strokeWidth="1.45" />
        </g>
        <g id={id + 'rose'} fill={wash}>
          <path d="M-15 123V101a15 15 0 0 1 30 0v22Z" />
          <path d="M-17 101a17 17 0 0 1 34 0M-16 124H16M-15 114H15M-10 114V123M-5 114V123M0 114V123M5 114V123M10 114V123" />
          <circle cy="101" r="12" fill={paper} />
          {Array.from({ length: 8 }, (_, i) => (
            <path key={i} transform={'rotate(' + i * 45 + ' 0 101)'} d="M0 99Q-5 93 0 90Q5 93 0 99Z" strokeWidth=".8" />
          ))}
          <circle cy="101" r="2.4" fill={paper} />
          <path d="M-30 122V102a4 4 0 0 1 8 0v20ZM22 122V102a4 4 0 0 1 8 0v20ZM-26 104V122M26 104V122" />
        </g>
      </defs>
      <g mask={'url(' + ref('edges') + ')'}>
        <circle cx="406" cy="54" r="36" fill="var(--campus-sun)" stroke="none" />
        <path opacity=".48" d="M112 80H169M142 75H178M127 70H154M358 29H402M385 34H459M437 39H480M68 93H146" />
        <path opacity=".8" strokeWidth="1.4" d="M170 45Q176 44 179 49Q181 43 187 42M196 55Q200 54 202 57Q204 53 209 53M232 38Q239 38 242 42Q244 36 251 35M457 59Q463 59 464 62Q467 58 471 58" />
        <path fill={wash} opacity=".6" stroke="none" d="M0 123Q62 102 112 110T219 95T359 102Q410 104 455 87T530 81V166H0Z" />
        <g opacity=".38">
          {Array.from({ length: 39 }, (_, i) => (
            <use key={i} href={ref('fir')} transform={'translate(' + (16 + i * 13) + ' 166) scale(' + (.55 + (i * 7 % 11) / 19) + ')'} />
          ))}
        </g>
        <g transform="translate(319 0)" strokeWidth=".98">
          <use href={ref('clock')} />
          <path d="M-130 168V73H130V168Z" fill={paper} />
          <path d="M-135 74L-88 65H88L135 74Z" fill={wash} />
          <path d="M-130 77H130M-130 129H130M-130 133H130M-130 164H130M44 105H130M-107 77V129M-67 77V129M71 77V164M108 77V164" />
          <use href={ref('rose')} x="-87" />
          {[58, 80, 99, 119].map((x) => (
            <g key={x}>
              <use href={ref('window')} x={x} y="99" />
              <use href={ref('window')} x={x} y="124" />
              <use href={ref('window')} x={x} y="157" />
              <use href={ref('window')} x={-x} y="157" />
            </g>
          ))}
          <path d="M-44 168V77H44V168Z" fill={paper} />
          {[-35, -18, 0, 18, 35].map((x) => (
            <use key={x} href={ref('bay')} x={x} transform={x === 0 ? 'scale(1.25 1)' : undefined} />
          ))}
          <path d="M-44 98H44M-44 103H44M-44 106H44M-44 127H44M-44 132H44M-44 134H44" />
          <path d="M-8 163V145H8V163Z" fill={wash} />
          <path d="M-44 157H-10V168H-44ZM44 157H10V168H44Z" fill={paper} />
          <path d="M0 149V162M-8 149H8M-44 163H44M-10 165.5H10M-13 168H13" />
          {[-37, -27, -17, 17, 27, 37].map((x) => (
            <path key={x} transform={'translate(' + x + ' 160)'} d="M-2 0L0 -1.5 2 0 0 1.5Z" fill={ink} />
          ))}
        </g>
        {[[78, 1.05], [116, 1.4], [144, 1.08], [168, 1.56], [204, .79], [236, .55], [259, .39],
          [383, .61], [414, .85], [445, 1.51], [481, 1.1]].map(([x, s]) => (
          <use key={x} href={ref('tree')} transform={'translate(' + x + ' 169) scale(' + s + ')'} />
        ))}
        <path d="M14 169H508M90 172H232M274 172H364M388 173H487M290 175H350" />
        <g strokeWidth=".9" opacity=".65">
          <path d="M64 180H156M182 184H268M313 180H372M400 182H469M106 194H207M32 187H118M218 194H245M271 202H340M356 191H462M249 209H283" />
          {Array.from({ length: 7 }, (_, i) => (
            <path key={i} transform={'translate(319 ' + (179 + i * 4) + ')'}
              d={i % 2 ? 'M-25 0H3M9 0H35M-68 0H-46' : 'M-43 0H-13M-9 0H14M24 0H48'} opacity={1 - i / 8} />
          ))}
        </g>
      </g>
    </svg>
  )
})
