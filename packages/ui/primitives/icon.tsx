import {
  ArrowLeft, ArrowUpRight, BookOpen, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown,
  ChevronUp, CircleAlert, CircleCheck, CircleHelp, CircleX, Clock3, Copy, Database, EllipsisVertical, ExternalLink, Info, Maximize2, Minimize2,
  FolderOpen, GitBranch, GitPullRequest, Github, Inbox, Laptop, Layers, LayoutGrid, Link2, ListFilter, LogOut, Menu, MessageSquare, Moon, Plug, Plus, UserRound, Bell,
  Quote, RefreshCw, Search, Settings, ShieldCheck, SlidersHorizontal, Sun, Terminal, TriangleAlert, X,
} from 'lucide-react';
import claudeLogo from '../branding/claude.svg';
import cursorLogo from '../branding/cursor.svg';
import githubLogo from '../branding/github.svg';
import linearLogo from '../branding/linear.svg';
import sentryLogo from '../branding/sentry.svg';
import slackLogo from '../branding/slack.svg';
import vercelLogo from '../branding/vercel.svg';

export const icons = {
  arrowLeft: ArrowLeft, arrow: ArrowUpRight, book: BookOpen, check: Check, checks: CheckCheck,
  down: ChevronDown, left: ChevronLeft, right: ChevronRight, up: ChevronUp, switcher: ChevronsUpDown, attention: TriangleAlert,
  alert: CircleAlert, good: CircleCheck, help: CircleHelp, info: Info, bad: CircleX, clock: Clock3, copy: Copy,
  database: Database, external: ExternalLink, branch: GitBranch, pr: GitPullRequest, github: Github,
  inbox: Inbox, laptop: Laptop, layers: Layers, link: Link2, menu: Menu, message: MessageSquare, moon: Moon, plug: Plug, plus: Plus,
  user: UserRound, bell: Bell, folderOpen: FolderOpen, workspace: LayoutGrid, captureRules: ListFilter, logout: LogOut,
  quote: Quote, refresh: RefreshCw, search: Search, settings: Settings, shield: ShieldCheck,
  filters: SlidersHorizontal, sun: Sun, terminal: Terminal, x: X,
  more: EllipsisVertical, maximize: Maximize2, minimize: Minimize2,
};
export type IconName = keyof typeof icons;
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const Glyph = icons[name];
  return <Glyph size={size} strokeWidth={1.7} aria-hidden="true" />;
}

const providerLogos: Record<string, string | undefined> = {
  claude: claudeLogo, cursor: cursorLogo, github: githubLogo, linear: linearLogo, slack: slackLogo, vercel: vercelLogo, sentry: sentryLogo,
};

export function Logo({ name, size = 16 }: { name: string; size?: number }) {
  const src = providerLogos[name];
  if (!src) return <Icon name="terminal" size={size}/>;
  return <img src={src} alt="" width={size} height={size} className={
    name === 'github' || name === 'linear' || name === 'vercel' || name === 'cursor' ? 'shrink-0 object-contain [html[data-theme=dark]_&]:invert' : 'shrink-0 object-contain'
  }/>;
}

export function Mark() {
  return <span className="renoMark" aria-hidden="true">
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
      <path d="M2.5 11V2.5h5.7M5.1 7.4 7 9.3l4.6-4.6" stroke="currentColor" strokeWidth="1.65"/>
      <path className="markDot" d="M10.3 10.2h2.3v2.3h-2.3z"/>
    </svg>
  </span>;
}
