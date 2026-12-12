/**
 * The file errors a newcomer can meet with their Tukole folder, said plainly with what to do about them. The usual
 * one is a Mac that has not let the AI app use the Documents folder, where Tukole's folder lives by default.
 */

/** One or two plain sentences for a folder problem, or null when the error is something else. */
export function folderProblem(err: unknown, folder = "Tukole's folder"): string | null {
  if (typeof err !== "object" || err === null) return null;
  const { code, path: where = folder, message = "" } = err as { code?: unknown; path?: string; message?: string };
  switch (code) {
    case "EACCES":
    case "EPERM":
      return `Tukole is not allowed to save files in ${where}. Let your AI app use that folder (on a Mac: System Settings > Privacy & Security > Files and Folders), or set TUKOLE_HOME to another folder, then quit and reopen the app.`;
    case "EROFS":
      return `${where} is on a drive that cannot be written to. Set TUKOLE_HOME to a folder on your own disk, then quit and reopen your AI app.`;
    case "ENOSPC":
      return `The disk is full, so Tukole could not save ${where}. Free up some space, then try again.`;
    case "ENOTDIR":
    case "EEXIST":
      return `Tukole could not make its folder at ${where} because a file is in the way. Move or rename that file, then quit and reopen your AI app.`;
    case "ERR_SQLITE_ERROR":
      // SQLite says only that it could not open its file: the folder it is in cannot be written.
      return /unable to open database file/i.test(message)
        ? `Tukole could not open its list of jobs and applications in ${folder}. Check that you can save files in that folder, then quit and reopen your AI app.`
        : null;
    default:
      return null;
  }
}
