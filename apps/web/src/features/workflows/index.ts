import { lazy } from 'react';

export { WorkflowsPage } from './components/workflows-page';
export { TemplatesPage } from './components/templates-page';
export { RunsPage } from './components/runs-page';
export { WorkflowSettingsPage } from './components/workflow-settings-page';
export { PendingChanges } from './components/pending-changes';
/** The editor and run history. Loaded when opened, so the canvas library stays out of the rest of the app. */
export const WorkflowPage = lazy(() => import('./components/workflow-page').then(({ WorkflowPage }) => ({ default: WorkflowPage })));
