import type { Meta, StoryObj } from '@storybook/react-vite';

const swatches = [
  ['Canvas', 'bg-[var(--canvas)]'], ['Panel', 'bg-[var(--panel)]'], ['Panel secondary', 'bg-[var(--panel-2)]'],
  ['Hover', 'bg-[var(--hover)]'], ['Selected', 'bg-[var(--selected)]'], ['Line', 'bg-[var(--line)]'],
  ['Ink', 'bg-[var(--ink)]'], ['Secondary ink', 'bg-[var(--ink-2)]'], ['Muted ink', 'bg-[var(--ink-3)]'],
  ['Brand', 'bg-[var(--brand)]'], ['Brand soft', 'bg-[var(--brand-soft)]'], ['Verified', 'bg-[var(--ok-bg)]'],
  ['Pending', 'bg-[var(--warn-bg)]'], ['Problem', 'bg-[var(--bad-bg)]'], ['Merged', 'bg-[var(--merge-bg)]'],
];
function Tokens() {
  return <div className="grid max-w-3xl gap-6">
    <section><h1 className="mb-3 text-lg font-semibold">Color</h1><div className="grid grid-cols-3 gap-3 sm:grid-cols-5">
      {swatches.map(([label, color]) => <div key={label}><div className={`h-10 rounded-(--radius-card) border border-[var(--line)] ${color}`}/><p className="mt-1">{label}</p></div>)}
    </div></section>
    <section className="flex flex-wrap items-center gap-4"><h2 className="font-semibold">Type</h2><span className="text-[length:var(--text-title)]">Schibsted Grotesk</span><code className="uiCode">JetBrains Mono</code></section>
    <section className="flex flex-wrap items-center gap-4"><h2 className="font-semibold">Radius</h2>
      <span className="rounded-(--radius-chip) border border-[var(--line)] p-2">Chip</span><span className="rounded-(--radius-input) border border-[var(--line)] p-2">Input</span>
      <span className="rounded-(--radius-card) border border-[var(--line)] p-2">Card</span><span className="rounded-(--radius-frame) border border-[var(--line)] p-2">Frame</span>
    </section>
    <section className="flex flex-wrap items-center gap-3"><h2 className="font-semibold">Spacing</h2>
      <span className="uiCode">2 · 4 · 6 · 8 · 10 · 12 · 14 · 16 · 20 · 24 · 28</span>
    </section>
  </div>;
}
export default { title: 'Reno/Tokens', component: Tokens } satisfies Meta<typeof Tokens>;
export const ThemeTokens: StoryObj<typeof Tokens> = {};
