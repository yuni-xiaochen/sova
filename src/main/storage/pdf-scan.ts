const TYPE_CODES = [47, 84, 121, 112, 101] // /Type
const COUNT_CODES = [47, 67, 111, 117, 110, 116] // /Count
const MAX_PROBES = 8
const PROBE_WINDOW = 512
const MAX_COUNT = 2_147_483_647

function isWhitespace(code: number) {
  return (
    code === 0 || code === 9 || code === 10 || code === 12 || code === 13 || code === 32
  )
}

function isDelimiter(code: number) {
  return (
    isWhitespace(code) ||
    code === 40 ||
    code === 41 ||
    code === 60 ||
    code === 62 ||
    code === 91 ||
    code === 93 ||
    code === 123 ||
    code === 125 ||
    code === 47 ||
    code === 37
  )
}

function isDigit(code: number) {
  return code >= 48 && code <= 57
}

type MainState = 'search' | 'afterType' | 'name'
type ProbePhase = 'search' | 'countWs' | 'afterWs' | 'digits'

interface CountProbe {
  phase: ProbePhase
  remaining: number
  matched: number
  value: number
}

/**
 * O(1)-memory streaming scanner for PDF /Type /Page objects and /Type /Pages /Count fallbacks.
 * Handles arbitrary whitespace spans and chunk boundaries without buffering the document.
 */
export class PdfPageScanner {
  pageCount = 0
  pageTreeCount = 0
  private state: MainState = 'search'
  private searchMatched = 0
  private name = ''
  private nameOverflow = false
  private probes: CountProbe[] = []

  feed(text: string) {
    for (let index = 0; index < text.length; index++) {
      this.feedCode(text.charCodeAt(index))
    }
  }

  end() {
    if (this.state === 'name') {
      this.finishName(-1, false)
    }
    for (const probe of this.probes) {
      if (probe.phase === 'digits') this.recordCount(probe.value)
    }
    this.probes = []
    this.state = 'search'
    this.searchMatched = 0
  }

  private feedCode(code: number) {
    if (this.state === 'search') {
      this.feedSearch(code)
    } else if (this.state === 'afterType') {
      if (isWhitespace(code)) {
        // Arbitrary whitespace between /Type and /Page is consumed in O(1) memory.
      } else if (code === 47) {
        this.state = 'name'
        this.name = ''
        this.nameOverflow = false
      } else {
        this.resetToSearch(code)
      }
    } else if (isDelimiter(code)) {
      this.finishName(code, true)
    } else if (!this.nameOverflow) {
      if (this.name.length >= 5) this.nameOverflow = true
      else this.name += String.fromCharCode(code)
    }
    this.feedProbes(code)
  }

  private feedSearch(code: number) {
    if (code === TYPE_CODES[this.searchMatched]) {
      this.searchMatched++
      if (this.searchMatched === TYPE_CODES.length) {
        this.state = 'afterType'
        this.searchMatched = 0
      }
    } else {
      this.searchMatched = code === 47 ? 1 : 0
    }
  }

  private resetToSearch(code: number) {
    this.state = 'search'
    this.searchMatched = 0
    this.feedSearch(code)
  }

  private finishName(delimiter: number, hasDelimiter: boolean) {
    const name = this.nameOverflow ? null : this.name
    this.name = ''
    this.nameOverflow = false
    if (name === 'Page') {
      this.pageCount++
    } else if (name === 'Pages') {
      this.startProbe()
    } else if (name === 'Type' && hasDelimiter && (isWhitespace(delimiter) || delimiter === 47)) {
      if (delimiter === 47) {
        this.state = 'name'
        this.name = ''
        this.nameOverflow = false
      } else {
        this.state = 'afterType'
      }
      this.searchMatched = 0
      return
    }
    if (!hasDelimiter) {
      this.state = 'search'
      this.searchMatched = 0
      return
    }
    this.resetToSearch(delimiter)
  }

  private startProbe() {
    if (this.probes.length >= MAX_PROBES) this.probes.shift()
    this.probes.push({ phase: 'search', remaining: PROBE_WINDOW, matched: 0, value: 0 })
  }

  private feedProbes(code: number) {
    if (this.probes.length === 0) return
    const kept: CountProbe[] = []
    for (const probe of this.probes) {
      if (this.feedProbe(probe, code)) kept.push(probe)
    }
    this.probes = kept
  }

  private feedProbe(probe: CountProbe, code: number) {
    if (probe.phase === 'search') {
      if (code === COUNT_CODES[probe.matched]) {
        probe.matched++
        if (probe.matched === COUNT_CODES.length) {
          probe.phase = 'countWs'
          probe.matched = 0
          return true
        }
      } else {
        probe.matched = code === 47 ? 1 : 0
      }
      probe.remaining--
      return probe.remaining >= 0
    }
    if (probe.phase === 'countWs') {
      if (isWhitespace(code)) {
        probe.phase = 'afterWs'
        return true
      }
      probe.phase = 'search'
      probe.matched = code === 47 ? 1 : 0
      probe.remaining--
      return probe.remaining >= 0
    }
    if (probe.phase === 'afterWs') {
      if (isWhitespace(code)) return true
      if (isDigit(code)) {
        probe.phase = 'digits'
        probe.value = code - 48
        return true
      }
      probe.phase = 'search'
      probe.matched = code === 47 ? 1 : 0
      probe.remaining--
      return probe.remaining >= 0
    }
    if (isDigit(code)) {
      if (probe.value <= MAX_COUNT) probe.value = probe.value * 10 + (code - 48)
      return true
    }
    this.recordCount(probe.value)
    return false
  }

  private recordCount(value: number) {
    if (Number.isSafeInteger(value) && value > this.pageTreeCount) {
      this.pageTreeCount = Math.min(value, MAX_COUNT)
    }
  }
}
