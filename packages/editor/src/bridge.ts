import type { JSONContent } from '@tiptap/core';
import type { EditorOptions } from './document';
import type { EditorMediaState } from './media';
import type { DocumentMediaPatch } from './media-patches';

declare global {
  interface Window {
    __DOOMPILE_DOCUMENT__?: JSONContent;
    __DOOMPILE_DOCUMENT_TOKEN__?: string;
    __DOOMPILE_DOCUMENT_PATCH__?: DocumentMediaPatch;
    __DOOMPILE_DARK__?: boolean;
    __DOOMPILE_AUTOFOCUS__?: boolean;
    __DOOMPILE_ACTIVE__?: boolean;
    __DOOMPILE_READONLY__?: boolean;
    __DOOMPILE_OPTIONS__?: EditorOptions;
    __DOOMPILE_MEDIA_STATE__?: EditorMediaState;
    __DOOMPILE_VISIBLE_VIEWPORT__?: { top: number; height: number } | null;
    ReactNativeWebView?: { postMessage: (value: string) => void };
  }
}
