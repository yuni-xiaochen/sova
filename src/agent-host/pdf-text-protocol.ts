export interface PdfTextWorkerRequest {
  type: 'extract'
  id: number
  filePath: string
  expectedHash: string
  pages: number[]
  targetPage: number
  maxChars: number
  cMapUrl: string
  standardFontDataUrl: string
  workerSrc: string
}

export interface PdfTextWorkerPage {
  page: number
  text: string
  truncated: boolean
}

export type PdfTextWorkerFailureReason =
  | 'encrypted'
  | 'invalid'
  | 'unsafe'
  | 'missing'
  | 'modified'
  | 'empty'
  | 'timeout'
  | 'error'

export type PdfTextWorkerResponse =
  | {
      type: 'result'
      id: number
      ok: true
      pages: PdfTextWorkerPage[]
      pageCount: number
      truncated: boolean
    }
  | { type: 'result'; id: number; ok: false; reason: PdfTextWorkerFailureReason; message?: string }
