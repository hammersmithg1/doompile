import { metadataFields } from "./content";
import type { JSONContent } from '@tiptap/core';

/** Normalize schema defaults without dropping meaningful document attributes. */
export function documentKey(content: JSONContent): string {
  const canonical = (node: JSONContent): JSONContent => {
    const result = { ...node };
    const attrs = Object.fromEntries(Object.entries(node.attrs ?? {}).filter(([key, value]) => {
      if (['dailyDate', 'parentId', 'captureId', 'capturedAt', 'taskId', 'board', 'dueDate', 'waveform', ...metadataFields].includes(key) && value === null) return false;
      if (['favorite', 'dailyTasks', 'checkOnly', 'priority', 'inProgress'].includes(key) && value === false || key === 'indent' && value === 0) return false;
      if (['meeting', 'audio', 'meetingLink', 'noteLink'].includes(node.type ?? '')) {
        if (['id', 'audioId', 'startedAt'].includes(key) && value === null || key === 'durationMs' && value === 0) return false;
        if (node.type !== 'audio' && key === 'title' && value === 'Встреча' || node.type === 'meeting' && key === 'status' && value === 'ready') return false;
      }
      return true;
    }));
    if (Object.keys(attrs).length) result.attrs = attrs;
    else delete result.attrs;
    if (result.content) result.content = result.content.map(canonical);
    return result;
  };
  return JSON.stringify(canonical(content), (_key, value) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}
