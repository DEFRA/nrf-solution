/**
 * @param {{ version: string, than: string }} versions - Two versions, e.g. 0.180.0 or 6.3
 * @returns {boolean} Whether the first is older
 */
export function isOlder({ version, than }) {
  const [found, other] = [version, than].map((each) =>
    each.split('.').map(Number)
  )
  const length = Math.max(found.length, other.length)
  for (let at = 0; at < length; at += 1) {
    const difference = (found[at] ?? 0) - (other[at] ?? 0)
    if (difference !== 0) return difference < 0
  }
  return false
}

/**
 * @param {string} said - What a command's --version printed
 * @returns {string | undefined} The version in it
 */
export const versionIn = (said) => /\d+\.\d+\.\d+/.exec(said)?.[0]
