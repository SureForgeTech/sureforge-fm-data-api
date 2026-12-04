// The facts the desktop journeys assert about the product, in one place.
//
// The desktop suite needs a packaged extension and a display, so it cannot run in a pull request.
// A journey's expectation therefore has to be held here, where a unit test can hold it against
// the code: when the product moves a fact, the unit test fails here rather than the journey
// failing on a machine nobody looks at.

/**
 * The walkthrough's steps, in the order the walkthrough offers them.
 *
 * The first-run journey checks that each of these is on the walkthrough page. The list is held
 * here so a unit test can compare it with the manifest, which is where the walkthrough is
 * declared.
 */
export const WALKTHROUGH_STEPS = [
  'Create an FM Web app',
  'Add a connection profile',
  'Connect and verify',
  'Run your first query',
  'Inspect a layout',
  'Generate typed code'
];

/**
 * The FileMaker field types a field row can show.
 *
 * The Explorer shows a field row as its name and then the field's type, the kind when the kind is
 * not the type's own name, and the repetition count: "text • calculation • x1". A row is a field
 * row when the type follows the name.
 */
const FIELD_TYPES = ['text', 'number', 'date', 'timeStamp', 'time', 'container'];

/**
 * Is this tree row a field row, with the type the Explorer shows?
 *
 * The Explorer writes the type, then the kind when the field has one, then the repetition count:
 * "text • calculation • x1". A field always carries a repetition count, so the type is always
 * followed by a separator.
 */
export function isFieldRow(row) {
  return new RegExp(`(?:${FIELD_TYPES.join('|')})\\s*[·•]`, 'i').test(String(row));
}

/** The Explorer names the list it could not load. */
export const EXPLORER_FAILURE_LABEL = 'Failed to load layouts';

/**
 * The reason an Explorer failure row carries.
 *
 * The row names what went wrong in one line and keeps the full cause in its tooltip, so the
 * reason is what is left of the row once the label is taken off it.
 */
export function explorerFailureReason(row) {
  return String(row).replace(new RegExp(EXPLORER_FAILURE_LABEL, 'i'), '').trim();
}

/**
 * What a reason has to look like to name the failure.
 *
 * The Explorer's short reason names the kind of failure and, when the server answered, its
 * status: "Server problem (HTTP 200)". A reason that names none of that is the generic advice,
 * which says nothing about what went wrong.
 */
export const EXPLORER_FAILURE_REASON = /problem|timed out|cancelled|code \d+|HTTP \d+/i;

/**
 * Read the tooltip of a tree row, which is where the Explorer keeps the full cause of a failure.
 *
 * The row is hovered and the hover widget is read. When no tooltip appears, the empty string is
 * returned and the caller decides what that means: a missing tooltip is not a failure of the
 * product.
 */
export async function readTreeTooltip(s, rowText) {
  const row = s.page.locator('.pane-body .monaco-list-row').filter({ hasText: rowText }).first();
  if (!(await row.count())) return '';
  await row.hover().catch(() => {});
  const widget = s.page.locator('.monaco-hover-content, .monaco-hover, .hover-widget').first();
  await widget.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  const text = (await widget.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  return text;
}

/**
 * The Script Runner asks the server for the script list when it opens. That request belongs to
 * the panel, not to a script run, so a check of "what did the run send" leaves it out.
 */
export const SCRIPT_LIST_REQUEST = /\/scripts(\?|$|\s)/;

/** Is this logged request one the script run itself sent? */
export function isScriptRunRequest(line) {
  return !/\/sessions/.test(line) && !SCRIPT_LIST_REQUEST.test(line);
}

/**
 * The Command Palette's two sides.
 *
 * The everyday commands are in the palette on their own; the rest wait behind the power-user
 * setting, which drives the `filemaker.powerUserMode` context that the manifest's `when` clauses
 * read. The palette-toggle journey checks one command from each side and toggles the setting, so
 * the names and the rule live here, where a unit test holds them against the manifest.
 */
export const POWER_USER_SETTING = 'filemaker.advanced.powerUserMode';
export const PALETTE_EVERYDAY_COMMAND = 'FileMaker: Add Connection Profile';
export const PALETTE_POWER_USER_COMMAND = 'FileMaker: Show Request History';

/**
 * The one-hour benchmark journey: connect to the hosted database, map the event registration form
 * to its fields, prepare the publishing folder, submit the form and see it in the staff review.
 *
 * The journey measures the path and the choices it takes. Every product name it relies on is
 * here, where a unit test holds each against the manifest, the shared starters or the product
 * source: when the product moves a name, the unit test fails here rather than the journey failing
 * on a machine nobody looks at.
 */
export const BENCHMARK_STARTER = 'Event Registration';
export const BENCHMARK_FIELDS_SOURCE = 'Use FileMaker fields';
/** The fields the benchmark maps from the hosted layout, in the order the form lists them. */
export const BENCHMARK_FIELDS = ['FirstName', 'LastName', 'Email', 'Notes'];
/** The submission the benchmark sends: the form's generated input ids, in the same order. */
export const BENCHMARK_SUBMISSION = {
  'field-1': 'Ada Lovelace',
  'field-2': 'Byron',
  'field-3': 'ada@example.com',
  'field-4': 'Coming both days'
};
export const PUBLISH_ACTION = 'Prepare for publishing';
/** The deployment contract lives beside the generated app, where regeneration cannot delete it. */
export const DEPLOY_FOLDER = '.fmweb/deploy';
// The deployment folder carries the contract; the app itself is the generated one.
export const GENERATED_APP_FOLDER = '.fmweb/generated/runtime-next';
// The generated folder is one unit: the app reads its forms and layouts from beside it.
export const GENERATED_ROOT_FOLDER = '.fmweb/generated';
// The guide names the production build; the package's own "build" is the type check.
export const APP_BUILD_COMMAND = ['next', 'build'];
export const APP_START_COMMAND = ['next', 'start', '--hostname', '127.0.0.1'];
export const DEPLOY_FILES = ['DEPLOY.md', '.env.example'];
/** The publish URL of the benchmark: the path the deployment serves the form on. */
export const PUBLISH_URL_PATH = '/intake/event-registration';
/** The preview's real-saves modal offers this button, naming the approved connection and layout. */
export const REAL_SAVES_LABEL = 'Enable FileMaker saves';
/**
 * The form editor's action that saves the mapping and starts the preview WITH real saves. The
 * other action saves and previews sample data, where no staff credential exists.
 */
export const REAL_SAVES_ACTION = 'filemaker';
/** The owner-only file the preview writes the staff sign-in password to. */
export const STAFF_CREDENTIAL_FILE = 'staff-credential';
