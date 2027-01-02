/**
 * Compact entrypoint for tests — returns the columns the vault table shows so
 * unit tests can assert the contract without walking the DOM.
 */
export function vaultColumns() {
  return [
    { key: 'name', label: 'Name' },
    { key: 'username', label: 'Username' },
    { key: 'uri', label: 'URI' },
    { key: 'folder', label: 'Folder' },
    { key: 'tags', label: 'Tags' },
    { key: 'actions', label: 'Actions' },
  ]
}
