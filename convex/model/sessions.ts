// Agent sessions as the app sees them, with the name of the device they ran on.
import type { QueryCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import type { Session } from '../../packages/core/index';
import type { WorkspaceScope } from './auth';

export function sessionData({ id, repo, branch, folder, startedAt, endedAt }: Doc<'sessions'>, machineLabel?: string): Session {
  return { id, repo, branch, folder, machineLabel, startedAt, endedAt };
}

export async function sessionsWithDevices(ctx: QueryCtx, sessions: (Doc<'sessions'> | null)[], scope: WorkspaceScope) {
  const scoped = sessions.filter((session): session is Doc<'sessions'> =>
    !!session && session.userId === scope.userId && session.workspaceId === scope.workspaceId);
  const ids = new Set(scoped.flatMap(({ machineId }) => machineId ? [machineId] : []));
  const devices = await Promise.all([...ids].map((id) => ctx.db.get('machines', id)));
  const labels = new Map(devices.flatMap((device) => device?.userId === scope.userId ? [[device._id, device.label] as const] : []));
  return scoped.map((session) => sessionData(session, session.machineId ? labels.get(session.machineId) : undefined));
}
