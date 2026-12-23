// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
// One look for each starter, on its form and on its record pages.
const styles = new Map([
  ['feedback-request', 'light'], ['suggestion-box', 'light'],
  ['contact-form', 'gray'], ['support-ticket', 'gray'],
  ['event-registration', 'warm'], ['rsvp', 'warm'],
  ['application', 'slate'], ['membership-signup', 'slate'], ['project-status-tracker', 'slate'],
  ['service-inquiry', 'cool'], ['appointment-request', 'cool'], ['people-directory', 'cool']
]);

export function portalStyle(intakeId: string): string {
  return styles.get(intakeId) ?? 'light';
}
