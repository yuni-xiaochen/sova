import { parentPort } from 'node:worker_threads'
import { extractPdfText } from './pdf-extract.ts'
import type { PdfTextWorkerRequest, PdfTextWorkerResponse } from './pdf-text-protocol.ts'

const port = parentPort
if (!port) throw new Error('PDF text worker requires a parent port')

port.on('message', (message: PdfTextWorkerRequest) => {
  if (!message || message.type !== 'extract') return
  void extractPdfText(message).then(
    (response) => {
      port.postMessage(response satisfies PdfTextWorkerResponse)
    },
    () => {
      port.postMessage({
        type: 'result',
        id: message.id,
        ok: false,
        reason: 'error',
      } satisfies PdfTextWorkerResponse)
    },
  )
})
