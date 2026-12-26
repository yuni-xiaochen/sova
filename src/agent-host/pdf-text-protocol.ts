export interface PdfTextWorkerRequest {
  type: 'extract'
  id: number
  filePath: string
  pages: number[]
  cMapUrl: string
  standardFontDataUrl: string
  workerSrc: string
}

export interface PdfTextWorkerPage {
  page: number
  text: string
}

export type PdfTextWorkerFailureReason = 'encrypted' | 'invalid' | 'empty' | 'timeout' | 'error'

export type PdfTextWorkerResponse =
  | { type: 'result'; id: number; ok: true; pages: PdfTextWorkerPage[]; pageCount: number }
  | { type: 'result'; id: number; ok: false; reason: PdfTextWorkerFailureReason; message?: string }
