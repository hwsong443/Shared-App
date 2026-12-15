/** Registry of unsaved work (e.g. a dirty recipe editor) so updates never reload over it. */
const dirty = new Set<string>();
export const markDirty = (id: string, isDirty: boolean) => (isDirty ? dirty.add(id) : dirty.delete(id));
export const hasDirtyWork = () => dirty.size > 0;
