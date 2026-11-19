// Vercel's REST API.
import { send, type RetryPolicy } from './http';

/** A request to api.vercel.com. `path` has no leading slash, e.g. `v9/projects/web`. */
export const vercel = (path: string, token: string, retry?: RetryPolicy) => send(`https://api.vercel.com/${path}`, { token, retry });
