// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
// One look for each starter, on its form and on its record pages.
const styles = new Map([
  ['feedback-request', 'light'], ['suggestion-box', 'light'],
  ['contact-form', 'gray'], ['support-ticket', 'gray'], ['signed-form', 'gray'],
  ['event-registration', 'warm'], ['rsvp', 'warm'],
  ['application', 'slate'], ['membership-signup', 'slate'], ['project-status-tracker', 'slate'],
  ['service-inquiry', 'cool'], ['appointment-request', 'cool'], ['people-directory', 'cool'], ['customer-portal', 'cool']
]);

export function portalStyle(intakeId: string): string {
  return styles.get(intakeId) ?? 'light';
}

/** WCAG relative luminance of a color given as 0–255 channels. */
function luminance(channels: number[]): number {
  const [red, green, blue] = channels.map((value) => {
    const part = value / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

const DARK = [0x0c, 0x18, 0x26];
const HEADER_TEXT = luminance([0xe6, 0xec, 0xf2]);

/**
 * How much of an accent goes into buttons, links and the header. The styles mix it with near-black;
 * a light accent gets a smaller share, so the text on top keeps a contrast of at least 4.5 to 1.
 */
export function accentShare(accent: string): number {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(accent);
  if (!hex) return 55;
  const color = hex.slice(1).map((part) => parseInt(part, 16));
  for (let share = 55; share > 30; share -= 5) {
    const mixed = color.map((value, index) => (value * share + DARK[index]! * (100 - share)) / 100);
    if ((HEADER_TEXT + 0.05) / (luminance(mixed) + 0.05) >= 4.6) return share;
  }
  return 30;
}

/** The accent a customer picked, as the page's style. */
export function accentStyle(accent: string | undefined): React.CSSProperties {
  const share = accent ? accentShare(accent) : 55;
  return {
    '--portal-accent': accent,
    ...(share === 55 ? {} : { '--portal-accent-share': `${share}%` })
  } as React.CSSProperties;
}
