import type { Session } from '@reno/core';

export const sessionLabel = (session?: Session) => session?.branch || session?.repo?.split('/').at(-1) || session?.folder || 'Claude Code';
export const glyph = (session?: Session) => sessionLabel(session).replace(/^(?:fix|feat|chore)[/-]/, '').charAt(0).toUpperCase();
