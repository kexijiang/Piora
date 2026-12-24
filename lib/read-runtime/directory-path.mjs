/**
 * Node can pass a doubled trailing separator to scandir for a Windows drive
 * root, which returns ENOENT on a substituted drive. Use the equivalent
 * directory entry for enumeration only, keeping the original paths in the UI.
 * @param {string} directory
 */
export function directoryForReaddir(directory) {
  return /^[a-z]:[\\/]+$/i.test(directory) ? directory.slice(0, 3) + "." : directory;
}
