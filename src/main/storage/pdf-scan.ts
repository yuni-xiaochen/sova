const TYPE_CODES = [47, 84, 121, 112, 101] // /Type
const COUNT_CODES = [47, 67, 111, 117, 110, 116] // /Count
const MAX_PROBES = 8
const PROBE_INTERVAL_BUDGET = 4096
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

type LexState = 'normal' | 'comment' | 'string'

interface CountProbe {
  phase: ProbePhase
  remaining: number
  matched: number
  value: number
  keywordPending: number
  depth: number
  pendingAngle: 0 | 1 | 2
  lex: LexState
  parenDepth: number
  escaped: boolean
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
    this.probes.push({
      phase: 'search',
      remaining: PROBE_INTERVAL_BUDGET,
      matched: 0,
      value: 0,
      keywordPending: 0,
      depth: 1,
      pendingAngle: 0,
      lex: 'normal',
      parenDepth: 0,
      escaped: false,
    })
  }

  private feedProbes(code: number) {
    if (this.probes.length === 0) return
    const kept: CountProbe[] = []
    for (const probe of this.probes) {
      if (this.feedProbe(probe, code)) kept.push(probe)
    }
    this.probes = kept
  }

  private chargeProbe(probe: CountProbe, amount: number) {
    probe.remaining -= amount
    return probe.remaining >= 0
  }

  private trackDictionaryDepth(probe: CountProbe, code: number) {
    if (code === 60) {
      if (probe.pendingAngle === 1) {
        probe.depth++
        probe.pendingAngle = 0
      } else {
        probe.pendingAngle = 1
      }
      return true
    }
    if (code === 62) {
      if (probe.pendingAngle === 2) {
        probe.pendingAngle = 0
        probe.depth--
        return probe.depth > 0
      }
      probe.pendingAngle = 2
      return true
    }
    probe.pendingAngle = 0
    return true
  }

  private failCandidate(probe: CountProbe, code: number) {
    const pending = probe.keywordPending
    probe.keywordPending = 0
    probe.phase = 'search'
    probe.value = 0
    if (code === 47) {
      probe.matched = 1
      return pending > 0 ? this.chargeProbe(probe, pending) : true
    }
    probe.matched = 0
    return this.chargeProbe(probe, pending + 1)
  }

  private enterLex(probe: CountProbe, startsComment: boolean, startsString: boolean) {
    if (startsComment) {
      probe.lex = 'comment'
      probe.parenDepth = 0
      probe.escaped = false
    } else if (startsString) {
      probe.lex = 'string'
      probe.parenDepth = 1
      probe.escaped = false
    }
  }

  private feedString(probe: CountProbe, code: number) {
    if (probe.escaped) {
      probe.escaped = false
      return isWhitespace(code) ? true : this.chargeProbe(probe, 1)
    }
    if (code === 92) {
      probe.escaped = true
      return this.chargeProbe(probe, 1)
    }
    if (code === 40) {
      probe.parenDepth++
      return this.chargeProbe(probe, 1)
    }
    if (code === 41) {
      probe.parenDepth--
      if (probe.parenDepth <= 0) {
        probe.parenDepth = 0
        probe.lex = 'normal'
      }
      return this.chargeProbe(probe, 1)
    }
    return isWhitespace(code) ? true : this.chargeProbe(probe, 1)
  }

  private processToken(probe: CountProbe, code: number) {
    if (probe.phase === 'search') {
      if (isWhitespace(code)) {
        if (probe.matched > 0) {
          const charged = probe.matched
          probe.matched = 0
          return this.chargeProbe(probe, charged)
        }
        return true
      }
      if (code === COUNT_CODES[probe.matched]) {
        probe.matched++
        if (probe.matched === COUNT_CODES.length) {
          probe.matched = 0
          probe.keywordPending = COUNT_CODES.length
          probe.value = 0
          probe.phase = 'countWs'
        }
        // Matching /Count itself never consumes interval budget.
        return true
      }
      if (probe.matched > 0) {
        const charged = probe.matched + (code === 47 ? 0 : 1)
        probe.matched = code === 47 ? 1 : 0
        return this.chargeProbe(probe, charged)
      }
      if (code === 47) {
        probe.matched = 1
        return true
      }
      return this.chargeProbe(probe, 1)
    }
    if (probe.phase === 'countWs') {
      if (isWhitespace(code)) {
        probe.phase = 'afterWs'
        return true
      }
      return this.failCandidate(probe, code)
    }
    if (probe.phase === 'afterWs') {
      if (isWhitespace(code)) return true
      if (isDigit(code)) {
        probe.phase = 'digits'
        probe.value = code - 48
        probe.keywordPending = 0
        return true
      }
      return this.failCandidate(probe, code)
    }
    if (isDigit(code)) {
      if (probe.value <= MAX_COUNT) probe.value = probe.value * 10 + (code - 48)
      return true
    }
    this.recordCount(probe.value)
    return false
  }

  private feedProbe(probe: CountProbe, code: number) {
    if (probe.lex === 'comment') {
      if (code !== 10 && code !== 13) {
        return isWhitespace(code) ? true : this.chargeProbe(probe, 1)
      }
      probe.lex = 'normal'
    } else if (probe.lex === 'string') {
      return this.feedString(probe, code)
    }
    if (!this.trackDictionaryDepth(probe, code)) return false
    const startsComment = code === 37
    const startsString = code === 40
    if (probe.depth > 1) {
      // Nested dictionaries never match /Count; only their angle brackets update depth.
      let charged = 0
      if (probe.phase !== 'search' || probe.matched > 0) {
        charged += probe.keywordPending + probe.matched
        probe.keywordPending = 0
        probe.phase = 'search'
        probe.matched = 0
      }
      if (!isWhitespace(code)) charged += 1
      const alive = charged === 0 ? true : this.chargeProbe(probe, charged)
      if (alive) this.enterLex(probe, startsComment, startsString)
      return alive
    }
    const alive = this.processToken(probe, code)
    if (alive) this.enterLex(probe, startsComment, startsString)
    return alive
  }

  private recordCount(value: number) {
    if (Number.isSafeInteger(value) && value > this.pageTreeCount) {
      this.pageTreeCount = Math.min(value, MAX_COUNT)
    }
  }
}
