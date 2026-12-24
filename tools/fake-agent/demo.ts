import { FakeAgentProvider } from './provider.ts'

const provider = new FakeAgentProvider(5)

const request = {
  sessionId: 'demo-session',
  turnId: 'turn-1',
  role: 'tutor' as const,
  action: 'explain' as const,
  prompt: '请用大白话解释梯度下降里的学习率衰减',
  selection: {
    documentId: 'ml-textbook-01',
    page: 42,
    exactQuote: 'learning rate decay stabilizes convergence near local minima',
  },
}

let outputChars = 0
let citations = 0
let cards = 0

for await (const event of provider.streamTurn(request)) {
  if (event.type === 'delta.text') outputChars += event.text.length
  if (event.type === 'citation.added') citations++
  if (event.type === 'card.suggested') cards++
}

if (outputChars === 0 || citations !== 1 || cards !== 1) {
  console.error('fake-agent smoke check failed')
  process.exit(1)
}

console.log(
  `fake-agent:demo passed (${outputChars} chars streamed, ${citations} citation, ${cards} card draft)`,
)
