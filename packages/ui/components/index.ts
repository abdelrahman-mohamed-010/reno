import { lazy } from 'react';

export * from './activity';
export * from './avatar-upload';
export * from './command-menu';
export * from './filter-popover';
export * from './property-picker';
export * from './date-range';
export * from './settings';
export * from './settings-panel';
export * from './setup';
export * from './surfaces';
export * from './table';
export * from './markdown';
export * from './workflows';
const loadMarkdownEditor = () => import('./markdown-editor');
export const MarkdownEditor = lazy(loadMarkdownEditor);
/** Fetches the editor's code ahead of time (when a comment that can be edited is on screen), so Edit opens at once. */
export const preloadMarkdownEditor = () => { void loadMarkdownEditor(); };
