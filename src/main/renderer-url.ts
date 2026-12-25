export function developmentEntry(input: string) {
  const url = new URL(input)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password
  )
    throw new Error('Invalid development renderer URL')
  return url
}
