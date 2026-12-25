export function parseSidebarColors(css: string) {
  const read = (block?: string) => {
    const color = block?.match(/--bg-sidebar\s*:\s*([^;}]*)/)?.[1].trim()
    if (!color || !/^#[0-9a-f]{6}$/i.test(color)) {
      throw new Error('Missing or invalid --bg-sidebar color')
    }
    return color
  }
  return {
    light: read(css.match(/:root\s*,\s*\[data-theme=['"]light['"]\]\s*\{([^}]*)\}/)?.[1]),
    dark: read(css.match(/\[data-theme=['"]dark['"]\]\s*\{([^}]*)\}/)?.[1]),
  }
}
