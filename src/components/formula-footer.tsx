type FormulaItem = {
  label: string;
  formula: string;
  note?: string;
};

type Props = {
  title?: string;
  items: FormulaItem[];
};

export function FormulaFooter({ title = "计算口径与公式", items }: Props) {
  if (!items.length) return null;
  return (
    <footer className="mt-3 rounded-xl border border-[var(--line)]/70 bg-black/15 px-3.5 py-2.5 text-[11px] leading-relaxed text-[var(--muted)]">
      <div className="mb-1.5 font-medium text-[var(--text)]/80">{title}</div>
      <ul className="space-y-1">
        {items.map((item) => (
          <li key={item.label} className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <span className="font-medium text-[var(--text)]/90">{item.label}：</span>
            <code className="rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--gold-bright)]/90">
              {item.formula}
            </code>
            {item.note && <span className="text-[var(--muted)]">{item.note}</span>}
          </li>
        ))}
      </ul>
    </footer>
  );
}
