import {
  ArrowLeft, ArrowUpRight, Bold, BookOpen, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown, Code2,
  ChevronUp, CircleAlert, CircleCheck, CircleHelp, CircleX, Clock3, Copy, Database, Download, EllipsisVertical, ExternalLink, Info, Maximize2, Minimize2,
  Ellipsis, Eye, FolderOpen, GitBranch, GitPullRequest, Github, Inbox, Italic, Laptop, Layers, LayoutGrid, Link2, List, ListFilter, ListOrdered, LogOut, Menu, MessageSquare, Moon, Pencil, Plug, Plus, Strikethrough, UserRound, Bell,
  Quote, RefreshCw, Search, Settings, ShieldCheck, SlidersHorizontal, StickyNote, Sun, Terminal, TriangleAlert, Volume2, X,
  Server,
  AlarmClock, ArrowUp, Lightbulb, CalendarClock, Command, Keyboard, ListTree, ListChecks, Minus, CircleStop, Cog, SquarePen, Flag, History, LayoutTemplate, Send, WandSparkles, Funnel, Hourglass, Mail, Play, Redo2, RotateCw, Scan, Split, SquareTerminal, Trash2, Undo2, UserRoundCheck, Workflow, Zap, ZoomIn, ZoomOut,
  Webhook, GitPullRequestDraft, GitPullRequestClosed, GitMerge, FileDiff, UserPlus, Users, MessageSquarePlus, Box, Tag,
} from 'lucide-react';
import claudeLogo from '../branding/claude.svg';
import codexLogo from '../branding/codex.svg';
import cursorLogo from '../branding/cursor.svg';
import githubLogo from '../branding/github.svg';
import linearLogo from '../branding/linear.svg';
import sentryLogo from '../branding/sentry.svg';
import slackLogo from '../branding/slack.svg';
import vercelLogo from '../branding/vercel.svg';
import mongodbLogo from '../branding/mongodb.svg';
import mysqlLogo from '../branding/mysql.svg';
import neonLogo from '../branding/neon.svg';
import planetscaleLogo from '../branding/planetscale.svg';
import postgresLogo from '../branding/postgres.svg';
import prismaLogo from '../branding/prisma.svg';
import redisLogo from '../branding/redis.svg';
import resendLogo from '../branding/resend.svg';
import supabaseLogo from '../branding/supabase.svg';
import cloudflareLogo from '../branding/cloudflare.svg';
import gcloudLogo from '../branding/gcloud.svg';
import kubernetesLogo from '../branding/kubernetes.svg';
import npmLogo from '../branding/npm.svg';
import stripeLogo from '../branding/stripe.svg';
import terraformLogo from '../branding/terraform.svg';
import csvLogo from '../branding/csv.svg';
import jsonLogo from '../branding/json.svg';

export const icons = {
  arrowLeft: ArrowLeft, arrow: ArrowUpRight, book: BookOpen, check: Check, checks: CheckCheck,
  down: ChevronDown, left: ChevronLeft, right: ChevronRight, up: ChevronUp, switcher: ChevronsUpDown, attention: TriangleAlert,
  alert: CircleAlert, good: CircleCheck, help: CircleHelp, info: Info, bad: CircleX, clock: Clock3, copy: Copy,
  database: Database, download: Download, external: ExternalLink, branch: GitBranch, pr: GitPullRequest, github: Github,
  inbox: Inbox, laptop: Laptop, layers: Layers, link: Link2, menu: Menu, message: MessageSquare, moon: Moon, plug: Plug, plus: Plus,
  user: UserRound, bell: Bell, folderOpen: FolderOpen, workspace: LayoutGrid, captureRules: ListFilter, logout: LogOut,
  quote: Quote, refresh: RefreshCw, search: Search, settings: Settings, shield: ShieldCheck,
  filters: SlidersHorizontal, sun: Sun, terminal: Terminal, volume: Volume2, x: X,
  more: EllipsisVertical, moreHorizontal: Ellipsis, maximize: Maximize2, minimize: Minimize2,
  edit: Pencil, bold: Bold, italic: Italic, code: Code2, bulletList: List, orderedList: ListOrdered, strike: Strikethrough, preview: Eye,
  calendar: CalendarClock, flag: Flag, filter: Funnel, wait: Hourglass, mail: Mail, play: Play, redo: Redo2, recheck: RotateCw, fit: Scan,
  split: Split, session: SquareTerminal, trash: Trash2, undo: Undo2, workflow: Workflow, zap: Zap, zoomIn: ZoomIn, zoomOut: ZoomOut,
  stop: CircleStop, note: StickyNote, approval: UserRoundCheck, tidy: WandSparkles, send: Send, templates: LayoutTemplate, history: History, cog: Cog,
  server: Server,
  webhook: Webhook, prDraft: GitPullRequestDraft, prClosed: GitPullRequestClosed, merged: GitMerge, changes: FileDiff, userPlus: UserPlus, users: Users, comment: MessageSquarePlus,
  arrowUp: ArrowUp, command: Command, keyboard: Keyboard, group: ListTree, snooze: AlarmClock, tip: Lightbulb, compose: SquarePen, select: ListChecks, minus: Minus, reno: RenoGlyph,
  project: Box, label: Tag,
};
export type IconName = keyof typeof icons;

/** Reno's logo as an icon, for Reno's own assistant: the same Echo mark as `Mark`, in the text color. */
function RenoGlyph({ size = 16 }: { size?: number; strokeWidth?: number; 'aria-hidden'?: boolean | 'true' | 'false' }) {
  return <svg width={size} height={size} viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path opacity=".4" d="M8 9l8 8 8-8"/>
    <path d="M8 15l8 8 8-8"/>
  </svg>;
}
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const Glyph = icons[name];
  return <Glyph size={size} strokeWidth={1.7} aria-hidden="true" />;
}

const providerLogos: Record<string, string | undefined> = {
  claude: claudeLogo, cursor: cursorLogo, codex: codexLogo, github: githubLogo, linear: linearLogo, slack: slackLogo, vercel: vercelLogo, sentry: sentryLogo,
  postgres: postgresLogo, supabase: supabaseLogo, neon: neonLogo, mysql: mysqlLogo, planetscale: planetscaleLogo, mongodb: mongodbLogo,
  redis: redisLogo, prisma: prismaLogo,
  // Money and production (packages/core/operations.ts). AWS has no logo here: Simple Icons doesn't carry it.
  stripe: stripeLogo, cloudflare: cloudflareLogo, terraform: terraformLogo, kubernetes: kubernetesLogo, gcloud: gcloudLogo, npm: npmLogo,
  // The Email integration sends through Resend.
  email: resendLogo, resend: resendLogo,
  // File export formats.
  csv: csvLogo, json: jsonLogo,
};
// Single-color marks that would disappear on a dark background.
const darkMarks = new Set(['github', 'linear', 'vercel', 'cursor', 'codex', 'planetscale', 'prisma', 'email', 'resend']);

// Services Reno has no logo for: an icon for what they are.
const serviceIcons: Record<string, IconName> = { database: 'database', operations: 'server', aws: 'server' };

export function Logo({ name, size = 16 }: { name: string; size?: number }) {
  const src = providerLogos[name];
  if (!src) return <Icon name={serviceIcons[name] ?? 'terminal'} size={size}/>;
  return <img src={src} alt="" width={size} height={size} className={
    darkMarks.has(name) ? 'shrink-0 object-contain [html[data-theme=dark]_&]:invert' : 'shrink-0 object-contain'
  }/>;
}

/**
 * A logo or icon with a small state badge in its corner, such as a saved view's: Slack, with claims that didn't match.
 * Without a badge it's just the logo or icon.
 */
export function BadgedGlyph({ logo, icon, badge, size = 15 }: {
  logo?: string; icon?: IconName; badge?: { icon: IconName; tone: 'warn' | 'mute' }; size?: number;
}) {
  const main = logo ? <Logo name={logo} size={size}/> : icon ? <Icon name={icon} size={size}/> : null;
  if (!badge || !main) return main;
  return <span className="badgedGlyph">{main}<span className="glyphBadge" data-tone={badge.tone}><Icon name={badge.icon} size={8}/></span></span>;
}

/** Reno's "Echo" mark: the faded chevron is what the agent said, the solid one what really happened. */
function Echo({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
    <path className="echoClaim" d="M8 9l8 8 8-8"/>
    <path className="echoReal" d="M8 15l8 8 8-8"/>
  </svg>;
}

export function Mark() {
  return <span className="renoMark" aria-hidden="true"><Echo size={32}/></span>;
}

/** The loading state: the mark's chevrons rise one after the other. Still for people who turn motion off. */
export function LoadingMark({ label }: { label: string }) {
  return <span className="loadingMark" role="status" aria-label={label}><Echo size={44}/></span>;
}
