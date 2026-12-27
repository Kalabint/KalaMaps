/** A file that cannot be imported; the message is shown to the user as it is. */
export class ImportFileError extends Error {}

export const CUT_OFF = 'The file is cut off or damaged.';
export const UNKNOWN_FILE = 'Not a GPX, CSV, GeoJSON or Google Timeline file.';
